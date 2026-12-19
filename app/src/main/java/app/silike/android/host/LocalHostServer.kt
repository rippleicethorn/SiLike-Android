package app.silike.android.host

import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.net.URLDecoder
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

/**
 * Opens a file bundled with the app (the silike web shell).
 *
 * [path] is relative to the shell root, such as `silike.js`. Returns null when the file does not exist.
 */
fun interface ShellSource {
    fun open(path: String): InputStream?
}

/**
 * The local host that the app's WebView loads: `http://127.0.0.1:<port>/`.
 *
 * It plays the part the origin server plays for the web version of silike:
 *
 *  - the Apache-2.0 web shell (index.html, silike.js, home.js, gpu.js, ...) is served from the APK;
 *  - the runtime, the EROFS system image (root-image/<sha>.part.gz) and the sample IPAs are bundled in the
 *    APK as well, so the app never needs the network: the shipped [upstreamBase] is only a development
 *    aid for the desktop host and the unit tests. With `upstreamBase = null` (what the app uses) any
 *    proxyable path that is not bundled is a plain 404;
 *  - every response carries COOP/COEP/CORP headers, which is what makes the page cross-origin isolated
 *    (SharedArrayBuffer, Atomics.wait and the runtime's worker pool need it);
 *  - `/__intent/ipa` hands the page an IPA that Android shared with the app (one shot).
 *
 * Only `java.*` APIs are used so that the very same class runs on Android and on the desktop JVM
 * (see `desktopHost` and the unit tests), where the whole boot can be exercised in a desktop browser.
 */
class LocalHostServer(
    private val port: Int,
    private val shell: ShellSource,
    cacheDir: File,
    /** Where uncached proxyable paths come from; null disables the network entirely (the app's mode). */
    private val upstreamBase: String? = DEFAULT_UPSTREAM,
    private val log: (String) -> Unit = {},
) {
    private val cacheRoot = File(cacheDir, "upstream")
    private val locks = ConcurrentHashMap<String, Any>()
    private val pendingIpa = AtomicReference<File?>(null)
    private val running = java.util.concurrent.atomic.AtomicBoolean(false)

    private var serverSocket: ServerSocket? = null
    private val workers = Executors.newCachedThreadPool { runnable ->
        Thread(runnable, "silike-host-conn").apply { isDaemon = true }
    }

    /** The bound port (useful when constructed with port 0). */
    val boundPort: Int get() = serverSocket?.localPort ?: port

    /**
     * Binds to 127.0.0.1:[port] and starts accepting connections. Throws [IOException] when the port
     * is in use, so the caller can try its next preferred port.
     */
    fun start(): Int {
        check(running.compareAndSet(false, true)) { "LocalHostServer already started" }
        val socket = ServerSocket()
        socket.reuseAddress = true
        try {
            socket.bind(InetSocketAddress(InetAddress.getByName(LOOPBACK), port), 128)
        } catch (error: IOException) {
            running.set(false)
            try { socket.close() } catch (_: IOException) {}
            throw error
        }
        serverSocket = socket
        cacheRoot.mkdirs()
        pruneStaleTemporaries()
        Thread({ acceptLoop(socket) }, "silike-host-accept").apply { isDaemon = true }.start()
        log("silike host listening on http://$LOOPBACK:${socket.localPort}/")
        return socket.localPort
    }

    fun stop() {
        if (!running.getAndSet(false)) return
        try { serverSocket?.close() } catch (_: IOException) {}
        workers.shutdownNow()
    }

    /** Makes [file] the next IPA the page can pick up from `/__intent/ipa`. Replaces an older pending one. */
    fun offerIpa(file: File) {
        pendingIpa.getAndSet(file)?.delete()
    }

    private fun acceptLoop(socket: ServerSocket) {
        while (running.get()) {
            val client = try {
                socket.accept()
            } catch (error: IOException) {
                if (running.get()) log("accept failed: ${error.message}")
                break
            }
            try {
                workers.execute { handle(client) }
            } catch (_: RuntimeException) {
                try { client.close() } catch (_: IOException) {}
            }
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Connection handling
    // ---------------------------------------------------------------------------------------------

    private fun handle(socket: Socket) {
        try {
            socket.use { client ->
                client.soTimeout = 30_000
                val input = BufferedInputStream(client.getInputStream())
                val output = BufferedOutputStream(client.getOutputStream(), 64 * 1024)

                val requestLine = readLine(input) ?: return
                val parts = requestLine.split(' ')
                if (parts.size < 2) return writeText(output, 400, "Bad Request", "text/plain; charset=utf-8", "bad request")
                val method = parts[0].uppercase(Locale.ROOT)
                if (method != "GET" && method != "HEAD") {
                    return writeText(output, 405, "Method Not Allowed", "text/plain; charset=utf-8", "method not allowed")
                }
                // Read (and ignore) headers to the blank line.
                while (true) {
                    val line = readLine(input) ?: break
                    if (line.isEmpty()) break
                }

                var target = parts[1]
                val query = target.indexOf('?')
                if (query >= 0) target = target.substring(0, query)
                val path = normalizePath(target)
                if (path == null) {
                    return writeText(output, 400, "Bad Request", "text/plain; charset=utf-8", "bad path")
                }

                when {
                    path == "index.html" || path == "" -> serveShell(output, method, "index.html")
                    path == INTENT_PATH -> servePendingIpa(output, method)
                    // The page registers ./sw.js for installable web copies; the app bundles the shell itself.
                    path == "sw.js" -> writeText(output, 404, "Not Found", "text/plain; charset=utf-8", "no service worker")
                    else -> {
                        val bundled = shell.open(path)
                        if (bundled != null) {
                            val bytes = bundled.use { it.readBytes() }
                            writeBytes(output, 200, "OK", mimeFor(path), bytes, "no-store", method == "HEAD")
                        } else if (!isProxyable(path)) {
                            writeText(output, 404, "Not Found", "text/plain; charset=utf-8", "not found")
                        } else {
                            serveUpstream(path, method, output)
                        }
                    }
                }
                output.flush()
            }
        } catch (_: IOException) {
            // The WebView closed the connection (page reload, cancelled fetch): nothing to do.
        } catch (error: Exception) {
            log("connection error: $error")
        }
    }

    private fun serveShell(output: OutputStream, method: String, path: String) {
        val bundled = shell.open(path)
        if (bundled == null) {
            writeText(output, 404, "Not Found", "text/plain; charset=utf-8", "missing from bundle: $path")
            return
        }
        val bytes = bundled.use { it.readBytes() }
        writeBytes(output, 200, "OK", mimeFor(path), bytes, "no-store", method == "HEAD")
    }

    private fun servePendingIpa(output: OutputStream, method: String) {
        val file = pendingIpa.getAndSet(null)
        if (file == null || !file.isFile) {
            writeText(output, 404, "Not Found", "text/plain; charset=utf-8", "no pending ipa")
            return
        }
        try {
            writeHead(output, 200, "OK", "application/octet-stream", file.length(), "no-store")
            if (method != "HEAD") {
                FileInputStream(file).use { input -> input.copyTo(output, 128 * 1024) }
            }
            output.flush()
        } finally {
            file.delete()
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Cached reverse proxy for the system image, the runtime and the samples
    // ---------------------------------------------------------------------------------------------

    private fun serveUpstream(path: String, method: String, output: OutputStream) {
        if (upstreamBase == null) {
            // Everything the page needs is bundled; nothing is ever fetched at runtime.
            return writeText(output, 404, "Not Found", "text/plain; charset=utf-8", "not bundled: $path")
        }
        val lock = locks.computeIfAbsent(path) { Any() }
        synchronized(lock) {
            val cached = cacheFile(path)
            if (cached.isFile && cached.length() > 0) {
                if (isMutableManifest(path)) {
                    val fresh = fetchBytesQuietly(path)
                    if (fresh != null) {
                        storeAtomically(path, fresh.bytes)
                        if (path == "prepared.json") {
                            pruneForManifest(fresh.bytes)
                            warmLazyRuntime()
                        }
                        return writeBytes(output, 200, "OK", mimeFor(path, fresh.contentType), fresh.bytes, "no-store", method == "HEAD")
                    }
                }
                return serveCachedFile(cached, path, method, output)
            }
            if (method == "HEAD") {
                return writeText(output, 200, "OK", mimeFor(path), "")
            }
            proxyAndCache(path, output)
        }
    }

    private fun serveCachedFile(file: File, path: String, method: String, output: OutputStream) {
        writeHead(output, 200, "OK", mimeFor(path), file.length(), "no-store")
        if (method != "HEAD") {
            FileInputStream(file).use { input -> input.copyTo(output, 128 * 1024) }
        }
    }

    /**
     * Streams an uncached path from the official origin: every byte goes to a temporary cache file and,
     * as it arrives, to the WebView (so first-start progress is live). A dropped client does not abort
     * filling the cache; a truncated or failed download is never committed.
     */
    private fun proxyAndCache(path: String, output: OutputStream) {
        val target = cacheFile(path)
        target.parentFile?.mkdirs()
        val temporary = File(target.parentFile, target.name + TEMP_INFIX + System.nanoTime())
        val connection = openUpstream(path, CONNECT_TIMEOUT_MS, READ_TIMEOUT_MS)
        var headersWritten = false
        try {
            val status = connection.responseCode
            if (status != HttpURLConnection.HTTP_OK) {
                val body = connection.errorStream?.use { it.readBytes() }
                    ?: "upstream answered HTTP $status".toByteArray()
                log("upstream $path -> HTTP $status")
                headersWritten = true
                return writeBytes(output, status, "Upstream Error", "text/plain; charset=utf-8", body, "no-store", false)
            }
            val type = mimeFor(path, connection.contentType)
            val declared = connection.contentLengthLong
            // Unknown length: HTTP/1.1 body delimited by Connection: close (announced in writeHead).
            writeHead(output, 200, "OK", type, if (declared >= 0) declared else null, "no-store")
            headersWritten = true
            var total = 0L
            var clientAlive = true
            connection.inputStream.use { upstream ->
                FileOutputStream(temporary).use { fileOut ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val read = upstream.read(buffer)
                        if (read < 0) break
                        fileOut.write(buffer, 0, read)
                        total += read
                        if (clientAlive) {
                            try {
                                output.write(buffer, 0, read)
                            } catch (_: IOException) {
                                clientAlive = false
                            }
                        }
                    }
                    fileOut.fd.sync()
                }
            }
            if (declared >= 0 && total != declared) {
                temporary.delete()
                log("upstream $path truncated ($total of $declared bytes)")
                return
            }
            if (!temporary.renameTo(target)) {
                // renameTo fails on some file systems when the target exists; replace it explicitly.
                target.delete()
                if (!temporary.renameTo(target)) {
                    temporary.copyTo(target, overwrite = true)
                    temporary.delete()
                }
            }
            log("cached $path ($total bytes)")
            if (path == "prepared.json") warmLazyRuntime()
        } catch (error: IOException) {
            temporary.delete()
            log("upstream $path failed: ${error.message}")
            if (!headersWritten) {
                // Nothing reached the page yet: answer with a proper error instead of a dropped socket.
                writeBytes(
                    output, 502, "Bad Gateway", "text/plain; charset=utf-8",
                    "silike could not reach the download server: ${error.message}".toByteArray(), "no-store", false,
                )
            }
        } finally {
            connection.disconnect()
            if (temporary.exists()) temporary.delete()
        }
    }

    private class Bytes(val bytes: ByteArray, val contentType: String?)

    private fun fetchBytesQuietly(path: String): Bytes? {
        val connection = openUpstream(path, REVALIDATE_CONNECT_TIMEOUT_MS, REVALIDATE_READ_TIMEOUT_MS)
        return try {
            if (connection.responseCode != HttpURLConnection.HTTP_OK) null
            else Bytes(connection.inputStream.use { it.readBytes() }, connection.contentType)
        } catch (_: IOException) {
            null
        } finally {
            connection.disconnect()
        }
    }

    private fun openUpstream(path: String, connectTimeoutMs: Int, readTimeoutMs: Int): HttpURLConnection {
        val base = upstreamBase ?: throw IOException("no upstream configured")
        val url = URL(base.trimEnd('/') + "/" + path)
        return (url.openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            instanceFollowRedirects = true
            connectTimeout = connectTimeoutMs
            readTimeout = readTimeoutMs
            // Ask for the stored bytes: the image parts are already gzip files (.part.gz) that the
            // page inflates itself, and Content-Length must describe what is actually transferred.
            setRequestProperty("Accept-Encoding", "identity")
            setRequestProperty("User-Agent", USER_AGENT)
        }
    }

    private fun cacheFile(path: String): File = File(cacheRoot, path)

    private fun storeAtomically(path: String, bytes: ByteArray) {
        val target = cacheFile(path)
        target.parentFile?.mkdirs()
        val temporary = File(target.parentFile, target.name + TEMP_INFIX + System.nanoTime())
        FileOutputStream(temporary).use { it.write(bytes) }
        if (!temporary.renameTo(target)) {
            target.delete()
            if (!temporary.renameTo(target)) {
                temporary.copyTo(target, overwrite = true)
                temporary.delete()
            }
        }
    }

    /**
     * Fetches the runtime files the shell only asks for the first time an app needs them — the
     * Metal-to-SPIR-V/WGSL shader compilers — as soon as the runtime manifest is known. Without this
     * a device that was online only for the boot would have to go online again to start a GPU-using
     * app. Best effort: failures are only logged and retried on the next launch that reaches upstream.
     */
    private fun warmLazyRuntime() {
        val manifest = cacheFile("prepared.json").takeIf { it.isFile }?.let { file ->
            try {
                file.readText()
            } catch (_: IOException) {
                null
            }
        } ?: return
        val runtimeId = RUNTIME_ID.find(manifest)?.groupValues?.get(1) ?: return
        for (name in LAZY_RUNTIME_FILES) {
            val path = "runtime/$runtimeId/$name"
            if (cacheFile(path).let { it.isFile && it.length() > 0 }) continue
            try {
                workers.execute {
                    try {
                        if (cacheFile(path).isFile) return@execute
                        val connection = openUpstream(path, CONNECT_TIMEOUT_MS, READ_TIMEOUT_MS)
                        try {
                            val status = connection.responseCode
                            if (status != HttpURLConnection.HTTP_OK) {
                                log("warm-up $path -> HTTP $status")
                                return@execute
                            }
                            val bytes = connection.inputStream.use { it.readBytes() }
                            if (bytes.isNotEmpty()) {
                                storeAtomically(path, bytes)
                                log("warmed $path (${bytes.size} bytes)")
                            }
                        } finally {
                            connection.disconnect()
                        }
                    } catch (error: IOException) {
                        log("warm-up $path failed: ${error.message}")
                    }
                }
            } catch (_: RuntimeException) {
                // The pool was shut down while stopping: the next start warms up again.
            }
        }
    }

    /** Drops cached generations the current prepared.json no longer points at (old runtime and image). */
    private fun pruneForManifest(manifest: ByteArray) {
        val text = String(manifest, Charsets.UTF_8)
        val runtimeId = RUNTIME_ID.find(text)?.groupValues?.get(1)
        val rootUrl = Regex(""""root"\s*:\s*\{[^}]*"url"\s*:\s*"[^"]*?/?([0-9a-f]{64})\.parts\.json"""").find(text)?.groupValues?.get(1)
        // runtime/<id>/ directories
        val runtimeDir = File(cacheRoot, "runtime")
        runtimeDir.listFiles()?.forEach { dir ->
            if (dir.isDirectory && dir.name != runtimeId) dir.deleteRecursively()
        }
        // root-image/: keep the current manifest and the parts it names.
        val imageDir = File(cacheRoot, "root-image")
        val manifestFile = rootUrl?.let { File(imageDir, "$it.parts.json") }
        val keepParts: Set<String>? = manifestFile?.takeIf { it.isFile }?.let { file ->
            Regex(""""encodedSha256"\s*:\s*"([0-9a-f]{64})"""").findAll(file.readText())
                .map { it.groupValues[1] + ".part.gz" }.toSet()
        }
        imageDir.listFiles()?.forEach { file ->
            val keep = file.name == manifestFile?.name || (keepParts != null && file.name in keepParts)
            if (!keep) file.delete()
        }
    }

    private fun pruneStaleTemporaries() {
        val cutoff = System.currentTimeMillis() - 12 * 3600_000L
        cacheRoot.walkTopDown().forEach { file ->
            if (file.isFile && file.name.contains(TEMP_INFIX) && file.lastModified() < cutoff) {
                file.delete()
            }
        }
    }

    // ---------------------------------------------------------------------------------------------
    // HTTP writing helpers
    // ---------------------------------------------------------------------------------------------

    private fun writeText(output: OutputStream, status: Int, reason: String, contentType: String, body: String) {
        writeBytes(output, status, reason, contentType, body.toByteArray(), "no-store", false)
    }

    private fun writeBytes(
        output: OutputStream, status: Int, reason: String, contentType: String,
        body: ByteArray, cacheControl: String, headOnly: Boolean,
    ) {
        writeHead(output, status, reason, contentType, body.size.toLong(), cacheControl)
        if (!headOnly) output.write(body)
        output.flush()
    }

    /**
     * Writes the status line, the isolation headers every response must carry and the body framing.
     * A null [length] means the body is delimited by closing the connection.
     */
    private fun writeHead(
        output: OutputStream, status: Int, reason: String, contentType: String,
        length: Long?, cacheControl: String,
    ) {
        val head = buildString {
            append("HTTP/1.1 ").append(status).append(' ').append(reason).append("\r\n")
            append("Content-Type: ").append(contentType).append("\r\n")
            if (length != null) append("Content-Length: ").append(length).append("\r\n")
            append("Cache-Control: ").append(cacheControl).append("\r\n")
            append("Cross-Origin-Opener-Policy: same-origin\r\n")
            append("Cross-Origin-Embedder-Policy: require-corp\r\n")
            append("Cross-Origin-Resource-Policy: same-origin\r\n")
            // Chromium 137+ alternative to COOP/COEP: an embedder (Android WebView) can let a listed
            // origin isolate itself from a Document-Isolation-Policy response header even where COOP/COEP
            // alone are not honoured. Ignored by engines and versions that do not know the header.
            append("Document-Isolation-Policy: isolate-and-require-corp\r\n")
            append("X-Content-Type-Options: nosniff\r\n")
            append("Connection: close\r\n")
            append("\r\n")
        }
        output.write(head.toByteArray(Charsets.ISO_8859_1))
    }

    private fun readLine(input: InputStream): String? {
        val buffer = ByteArrayOutputStream(128)
        while (true) {
            val byte = input.read()
            if (byte < 0) return if (buffer.size() == 0) null else buffer.toString("ISO-8859-1")
            if (byte == '\n'.code) break
            if (byte != '\r'.code) buffer.write(byte)
            if (buffer.size() > 16 * 1024) throw IOException("request header line too long")
        }
        return buffer.toString("ISO-8859-1")
    }

    companion object {
        const val DEFAULT_UPSTREAM = "https://run.silike.app/"
        const val LOOPBACK = "127.0.0.1"
        const val INTENT_PATH = "__intent/ipa"
        const val USER_AGENT = "silike-android/0.1 (Android)"

        private const val TEMP_INFIX = ".tmp-"
        private const val CONNECT_TIMEOUT_MS = 15_000
        private const val READ_TIMEOUT_MS = 60_000
        private const val REVALIDATE_CONNECT_TIMEOUT_MS = 4_000
        private const val REVALIDATE_READ_TIMEOUT_MS = 8_000

        private val SEGMENT = Regex("^[A-Za-z0-9._-]+$")
        private val MUTABLE_MANIFESTS = setOf("prepared.json", "samples.json")
        private val RUNTIME_ID = Regex(""""runtime"\s*:\s*\{[^}]*"id"\s*:\s*"([0-9a-f]{64})"""")

        /** Runtime files loaded on demand (gpu.js loadCompilers), not part of the boot download. */
        private val LAZY_RUNTIME_FILES = listOf("silike-shaders.js", "silike-shaders.wasm", "neo_wgsl.wasm")

        /** Normalizes a request target to a path relative to the origin, or null when it is unsafe. */
        fun normalizePath(rawTarget: String): String? {
            val withoutQuery = rawTarget.substringBefore('#').substringBefore('?')
            val decoded = try {
                URLDecoder.decode(withoutQuery, "UTF-8")
            } catch (_: IllegalArgumentException) {
                return null
            }
            if (decoded.contains('\u0000') || decoded.contains('\\')) return null
            val segments = decoded.split('/').filter { it.isNotEmpty() }
            if (segments.any { it == "." || it == ".." || !SEGMENT.matches(it) }) return null
            return segments.joinToString("/")
        }

        /** Whether a path may be proxied and cached (content-addressed origin paths only). */
        fun isProxyable(path: String): Boolean =
            path == "prepared.json" || path == "samples.json" ||
                path.startsWith("runtime/") || path.startsWith("root-image/") || path.startsWith("samples/")

        fun isMutableManifest(path: String): Boolean = path in MUTABLE_MANIFESTS

        fun mimeFor(path: String, upstreamContentType: String? = null): String {
            val fromUpstream = upstreamContentType?.trim()?.substringBefore(';')?.lowercase(Locale.ROOT)
            if (!fromUpstream.isNullOrEmpty() && fromUpstream != "application/octet-stream" &&
                fromUpstream != "binary/octet-stream"
            ) {
                val textual = fromUpstream.startsWith("text/") || fromUpstream == "application/json" ||
                    fromUpstream == "application/manifest+json" || fromUpstream == "application/javascript"
                return when {
                    !textual -> fromUpstream
                    upstreamContentType.contains("charset", ignoreCase = true) -> upstreamContentType
                    else -> "$fromUpstream; charset=utf-8"
                }
            }
            val name = path.substringAfterLast('/').lowercase(Locale.ROOT)
            return when {
                name.endsWith(".html") || name.endsWith(".htm") -> "text/html; charset=utf-8"
                name.endsWith(".js") || name.endsWith(".mjs") -> "text/javascript; charset=utf-8"
                name.endsWith(".css") -> "text/css; charset=utf-8"
                name.endsWith(".json") -> "application/json; charset=utf-8"
                name.endsWith(".webmanifest") -> "application/manifest+json; charset=utf-8"
                name.endsWith(".wasm") -> "application/wasm"
                name.endsWith(".png") -> "image/png"
                name.endsWith(".jpg") || name.endsWith(".jpeg") -> "image/jpeg"
                name.endsWith(".svg") -> "image/svg+xml"
                name.endsWith(".gz") -> "application/gzip"
                name.endsWith(".ipa") -> "application/octet-stream"
                name.endsWith(".txt") -> "text/plain; charset=utf-8"
                else -> "application/octet-stream"
            }
        }
    }
}