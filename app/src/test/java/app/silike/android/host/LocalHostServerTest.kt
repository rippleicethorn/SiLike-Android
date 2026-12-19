package app.silike.android.host

import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URL
import java.nio.file.Files
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger

class LocalHostServerTest {

    private lateinit var tempRoot: File
    private lateinit var shellDir: File
    private var host: LocalHostServer? = null
    private var upstream: HttpServer? = null

    @Before
    fun setUp() {
        tempRoot = Files.createTempDirectory("silike-host-test").toFile()
        shellDir = File(tempRoot, "shell").apply { mkdirs() }
        // The real bundled shell when the tests run from the project (Gradle does).
        val realShell = File("src/main/assets/silike")
        if (realShell.isDirectory) {
            realShell.copyRecursively(shellDir, overwrite = true)
        } else {
            File(shellDir, "index.html").writeText("<!doctype html><title>silike</title>")
            File(shellDir, "silike.js").writeText("// SPDX-License-Identifier: Apache-2.0\nexport const ok = 1;")
        }
    }

    @After
    fun tearDown() {
        host?.stop()
        host = null
        upstream?.stop(0)
        upstream = null
        tempRoot.deleteRecursively()
    }

    private fun directoryShell(dir: File) = ShellSource { path ->
        val file = File(dir, path)
        if (file.isFile) FileInputStream(file) else null
    }

    private fun startHost(upstreamBase: String? = null): LocalHostServer {
        // Offline hosts serve the bundled runtime/image/samples from the shell directory. When an
        // upstream is configured, those paths are hidden from the bundle so the proxy path is exercised.
        val exposeBundledResources = upstreamBase == null
        val shell = ShellSource { path ->
            if (!exposeBundledResources && LocalHostServer.isProxyable(path)) {
                null
            } else {
                val file = File(shellDir, path)
                if (file.isFile) FileInputStream(file) else null
            }
        }
        val server = LocalHostServer(
            port = 0,
            shell = shell,
            cacheDir = File(tempRoot, "cache"),
            upstreamBase = upstreamBase,
        )
        server.start()
        host = server
        return server
    }

    private class Reply(val status: Int, val headers: Map<String, String>, val body: ByteArray) {
        val text: String get() = String(body, Charsets.UTF_8)
    }

    private fun request(port: Int, path: String, method: String = "GET"): Reply {
        val connection = URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection
        connection.requestMethod = method
        connection.connectTimeout = 5000
        connection.readTimeout = 30000
        val status = connection.responseCode
        val headers = connection.headerFields
            .filterKeys { it != null }
            .mapKeys { it.key.lowercase() }
            .mapValues { it.value.joinToString(", ") }
        val stream: InputStream? = if (status < 400) connection.inputStream else connection.errorStream
        val body = stream?.use { it.readBytes() } ?: ByteArray(0)
        connection.disconnect()
        return Reply(status, headers, body)
    }

    private fun rawRequest(port: Int, requestLine: String): Reply {
        Socket("127.0.0.1", port).use { socket ->
            socket.soTimeout = 5000
            socket.getOutputStream().write("$requestLine\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n".toByteArray())
            socket.getOutputStream().flush()
            val raw = BufferedInputStream(socket.getInputStream()).readBytes()
            val text = String(raw, Charsets.ISO_8859_1)
            val split = text.indexOf("\r\n\r\n")
            val head = text.substring(0, split).lines()
            val status = head.first().split(' ')[1].toInt()
            val headers = head.drop(1).filter { it.contains(':') }
                .associate { it.substringBefore(':').trim().lowercase() to it.substringAfter(':').trim() }
            return Reply(status, headers, raw.copyOfRange(split + 4, raw.size))
        }
    }

    private fun sha256(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    // ---------------------------------------------------------------------------------------------

    @Test
    fun servesBundledShellWithIsolationHeaders() {
        val server = startHost()
        val reply = request(server.boundPort, "/")
        assertEquals(200, reply.status)
        assertEquals("same-origin", reply.headers["cross-origin-opener-policy"])
        assertEquals("require-corp", reply.headers["cross-origin-embedder-policy"])
        assertEquals("same-origin", reply.headers["cross-origin-resource-policy"])
        assertTrue(reply.headers["content-type"]!!.startsWith("text/html"))
        assertTrue(reply.text.contains("<title>silike</title>"))

        val script = request(server.boundPort, "/silike.js")
        assertEquals(200, script.status)
        assertTrue(script.headers["content-type"]!!.startsWith("text/javascript"))
        assertTrue(script.text.contains("SPDX-License-Identifier: Apache-2.0"))

        // The service worker script is not part of the app (the shell is already local).
        assertEquals(404, request(server.boundPort, "/sw.js").status)
    }

    @Test
    fun rejectsUnsafePaths() {
        assertNull(LocalHostServer.normalizePath("/../secret"))
        assertNull(LocalHostServer.normalizePath("/runtime/%2e%2e/%2e%2e/secret"))
        assertNull(LocalHostServer.normalizePath("/a\\b"))
        assertEquals("runtime/abc/silike-runtime.js", LocalHostServer.normalizePath("/runtime/abc/silike-runtime.js?x=1"))

        val server = startHost()
        // Raw socket: URL clients would normalize ".." away before sending it.
        assertEquals(400, rawRequest(server.boundPort, "GET /../secret HTTP/1.1").status)
        assertEquals(404, request(server.boundPort, "/not-a-real-shell-file.js").status)
        assertFalse(File(tempRoot, "secret").exists())
    }

    @Test
    fun proxiesUpstreamOnceAndServesFromCacheOffline() {
        val hits = AtomicInteger(0)
        val runtimeBytes = ByteArray(300_000) { (it * 31 + 7).toByte() }
        val partBytes = ByteArray(200_000) { (it * 17 + 3).toByte() }
        // Only fetched on demand by the page (shader compilers); the host warms them itself.
        val shadersBytes = "/* silike-shaders */".toByteArray()
        val wgslBytes = byteArrayOf(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00)
        val api = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        api.createContext("/") { exchange ->
            val path = exchange.requestURI.path
            hits.incrementAndGet()
            val (type, body) = when {
                path == "/prepared.json" -> "application/json" to """{"root":{"id":"r","url":"./root-image/${"a".repeat(64)}.parts.json"},"runtime":{"id":"${"b".repeat(64)}"}}""".toByteArray()
                path.endsWith("/silike-runtime.wasm") -> "application/wasm" to runtimeBytes
                path.endsWith("/silike-shaders.js") -> "text/javascript" to shadersBytes
                path.endsWith("/neo_wgsl.wasm") -> "application/wasm" to wgslBytes
                path.endsWith(".part.gz") -> "application/gzip" to partBytes
                else -> { exchange.sendResponseHeaders(404, -1); exchange.close(); return@createContext }
            }
            exchange.responseHeaders.add("Content-Type", type)
            exchange.sendResponseHeaders(200, body.size.toLong())
            exchange.responseBody.use { it.write(body) }
        }
        api.start()
        upstream = api
        val base = "http://127.0.0.1:${api.address.port}/"

        val server = startHost(base)

        // Mutable manifest: first GET fills the cache.
        val manifest = request(server.boundPort, "/prepared.json")
        assertEquals(200, manifest.status)
        assertTrue(manifest.text.contains("\"root\""))
        assertTrue(manifest.headers["content-type"]!!.startsWith("application/json"))

        // Immutable runtime + image files are fetched once, then always from disk.
        val runtimePath = "/runtime/${"b".repeat(64)}/silike-runtime.wasm"
        val runtimeFirst = request(server.boundPort, runtimePath)
        assertEquals(200, runtimeFirst.status)
        assertEquals("application/wasm", runtimeFirst.headers["content-type"])
        assertArrayEquals(runtimeBytes, runtimeFirst.body)
        val partPath = "/root-image/${"c".repeat(64)}.part.gz"
        val part = request(server.boundPort, partPath)
        assertEquals(200, part.status)
        assertArrayEquals(partBytes, part.body)

        // Seeing prepared.json is enough for the host to warm the lazy shader compilers on its own.
        val cache = File(tempRoot, "cache/upstream")
        val shadersFile = File(cache, "runtime/${"b".repeat(64)}/silike-shaders.js")
        val wgslFile = File(cache, "runtime/${"b".repeat(64)}/neo_wgsl.wasm")
        val deadline = System.currentTimeMillis() + 10_000
        while ((!shadersFile.isFile || !wgslFile.isFile) && System.currentTimeMillis() < deadline) Thread.sleep(25)
        assertTrue("silike-shaders.js was warmed", shadersFile.isFile)
        assertTrue("neo_wgsl.wasm was warmed", wgslFile.isFile)
        val hitsBeforeOffline = hits.get()

        // Upstream goes away: cached data must still be served.
        api.stop(0)
        upstream = null
        assertArrayEquals(runtimeBytes, request(server.boundPort, runtimePath).body)
        assertEquals("no new upstream fetch for an immutable file", hitsBeforeOffline, hits.get())
        assertTrue(request(server.boundPort, "/prepared.json").text.contains("\"root\""))
        assertArrayEquals(partBytes, request(server.boundPort, partPath).body)
        assertArrayEquals(shadersBytes, request(server.boundPort, "/runtime/${"b".repeat(64)}/silike-shaders.js").body)
        assertArrayEquals(wgslBytes, request(server.boundPort, "/runtime/${"b".repeat(64)}/neo_wgsl.wasm").body)
        assertEquals("warm-up files never needed upstream again", hitsBeforeOffline, hits.get())

        // All cached files are on disk and intact.
        assertEquals(sha256(runtimeBytes), sha256(File(cache, "runtime/${"b".repeat(64)}/silike-runtime.wasm").readBytes()))
        assertEquals(sha256(partBytes), sha256(File(cache, "root-image/${"c".repeat(64)}.part.gz").readBytes()))
    }

    @Test
    fun servesBundledRuntimeAndImageWithoutNetwork() {
        // The app starts the host with no upstream at all: everything must come out of the APK.
        val server = startHost(upstreamBase = null)
        val manifest = request(server.boundPort, "/prepared.json")
        assertEquals(200, manifest.status)
        assertTrue(manifest.text.contains("\"runtime\""))
        val runtimePath = Regex(""""base"\s*:\s*"\./(runtime/[0-9a-f]{64}/)"""").find(manifest.text)!!.groupValues[1]
        for (name in listOf("silike-runtime.js", "silike-runtime.wasm", "image_fetch.js", "bundle_fetch.js",
            "silike-shaders.js", "neo_wgsl.wasm")) {
            val bundled = File(shellDir, runtimePath + name)
            if (!bundled.isFile) continue // synthetic shell in a non-Gradle run
            val reply = request(server.boundPort, "/$runtimePath$name")
            assertEquals("$name status", 200, reply.status)
            assertArrayEquals("$name bytes", bundled.readBytes(), reply.body)
            assertTrue(reply.headers["cross-origin-embedder-policy"] == "require-corp")
        }
        val parts = Regex(""""url"\s*:\s*"\./(root-image/[0-9a-f]{64}\.parts\.json)"""").find(manifest.text)!!.groupValues[1]
        assertEquals(200, request(server.boundPort, "/$parts").status)
        assertEquals(200, request(server.boundPort, "/samples.json").status)
        // Samples named by samples.json are in the bundle too.
        for (sample in Regex("""\./(samples/[^"]+\.ipa)"""").findAll(request(server.boundPort, "/samples.json").text)) {
            assertEquals(200, request(server.boundPort, "/" + sample.groupValues[1]).status)
        }
        // Nothing is fetched from anywhere: unknown proxyable paths are a plain 404.
        val missing = request(server.boundPort, "/runtime/abc/nope.js")
        assertEquals(404, missing.status)
        assertTrue(missing.text.contains("not bundled"))
    }

    @Test
    fun reportsUpstreamFailureWhenNothingIsCached() {
        // Only when an upstream is configured (desktop debugging): a missing path reports 502.
        val server = startHost("http://127.0.0.1:1/never")
        val reply = request(server.boundPort, "/runtime/abc/silike-runtime.js")
        assertEquals(502, reply.status)
        assertTrue(reply.text.contains("could not reach"))
        // Nothing was committed to the cache.
        assertFalse(File(tempRoot, "cache/upstream/runtime/abc/silike-runtime.js").exists())
    }

    @Test
    fun pendingIpaIsServedOnceThenDeleted() {
        val server = startHost()
        assertEquals(404, request(server.boundPort, "/__intent/ipa").status)

        val ipa = File(tempRoot, "shared.ipa").apply { writeBytes(ByteArray(2048) { it.toByte() }) }
        server.offerIpa(ipa)
        val reply = request(server.boundPort, "/__intent/ipa")
        assertEquals(200, reply.status)
        assertEquals("application/octet-stream", reply.headers["content-type"])
        assertArrayEquals(ByteArray(2048) { it.toByte() }, reply.body)
        assertFalse("served IPA is deleted", ipa.exists())
        assertEquals(404, request(server.boundPort, "/__intent/ipa").status)
    }

    @Test
    fun mimeTypesFollowTheFileKind() {
        assertEquals("application/wasm", LocalHostServer.mimeFor("silike-runtime.wasm"))
        assertEquals("text/javascript; charset=utf-8", LocalHostServer.mimeFor("home.js"))
        assertEquals("application/json; charset=utf-8", LocalHostServer.mimeFor("prepared.json"))
        assertNotNull(LocalHostServer.mimeFor("x", "text/html; charset=utf-8"))
        assertEquals("image/png", LocalHostServer.mimeFor("icon-192.png", "image/png"))
        assertEquals("application/gzip", LocalHostServer.mimeFor("abc.part.gz", "application/gzip"))
    }
}