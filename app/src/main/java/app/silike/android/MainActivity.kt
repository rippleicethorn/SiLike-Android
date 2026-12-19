package app.silike.android

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Insets
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.webkit.Profile
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.silike.android.host.LocalHostServer
import app.silike.android.host.ShellSource
import java.io.File
import java.io.InputStream

/**
 * silike for Android: a native shell around the silike system.
 *
 * silike's system is one program: the runtime (WebAssembly) and its EROFS system image. The web
 * version runs it in a browser tab; this app runs the very same system inside an Android WebView,
 * whose V8 compiles the WebAssembly to native ARM64 code — nothing is emulated, the same property
 * the web version has ("one system, two places").
 *
 * What the app adds over a plain browser tab:
 *  - it hosts the origin itself ([LocalHostServer] on 127.0.0.1): the web shell ships in the APK,
 *    the system image and runtime are fetched once from the official server and cached on disk, so
 *    later launches start offline;
 *  - it is a real launcher app: full-screen, no browser chrome, no address bar;
 *  - IPA files can be opened from the system file manager, a share sheet or an in-app picker.
 *
 * Two ways to run the page, picked at launch:
 *  - embedded: the app's WebView, when it supports the cross-origin isolation allowlist
 *    ([WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST], current Android System WebView). Stock
 *    WebView does not honour COOP/COEP, so without that allowlist the runtime never sees a
 *    `crossOriginIsolated` context and refuses to start;
 *  - handed off: on older WebViews the same local origin is opened in an installed Chromium
 *    browser (Chrome first, through a Custom Tab), which isolates it natively. The local host keeps
 *    running in this app while the browser is in front.
 */
class MainActivity : Activity() {

    private var server: LocalHostServer? = null
    private var webView: WebView? = null
    private var pickFileCallback: ValueCallback<Array<Uri>>? = null
    private var installWhenReady = false
    private var pageReady = false

    /** True when the page runs in this app's WebView, false when it was handed to a browser. */
    private var embedded = false
    private var handoffOrigin: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.setBackgroundDrawable(android.graphics.drawable.ColorDrawable(BACKGROUND))
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }

        // Touch the WebView class first so the system's WebView provider is loaded and can be queried.
        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)

        val host = startHostServer()
        if (host == null) {
            showFatal(getString(R.string.error_host_start))
            return
        }
        server = host
        val origin = "http://${LocalHostServer.LOOPBACK}:${host.boundPort}"

        if (prepareEmbeddedIsolation(origin)) {
            embedded = true
            val web = createWebView()
            webView = web
            setContentView(web, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            enterImmersive()
            web.loadUrl("$origin/")
            handleIpaIntent(intent)
        } else {
            embedded = false
            handoffOrigin = origin
            // Without this the system freezes the app as soon as the browser is in front, and the
            // local host stops answering the page.
            startForegroundService(Intent(this, HostService::class.java))
            showHandoff()
            openExternally(origin)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIpaIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        webView?.onResume()
        if (embedded) enterImmersive()
    }

    override fun onPause() {
        webView?.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        pickFileCallback?.onReceiveValue(null)
        pickFileCallback = null
        webView?.let { web ->
            (web.parent as? ViewGroup)?.removeView(web)
            web.destroy()
        }
        webView = null
        stopService(Intent(this, HostService::class.java))
        server?.stop()
        server = null
        super.onDestroy()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus && embedded) enterImmersive()
    }

    // ---------------------------------------------------------------------------------------------
    // The local host
    // ---------------------------------------------------------------------------------------------

    private fun startHostServer(): LocalHostServer? {
        val shell = AssetShellSource(resources.assets)
        val cache = File(filesDir, "host-cache")
        val preferences = getSharedPreferences("host", MODE_PRIVATE)
        val saved = preferences.getInt("port", DEFAULT_PORT)

        // The origin (scheme, host, port) scopes the WebView's storage: the OPFS image, installed
        // apps and their data all live under it. Keep the port stable, try a few neighbours only if
        // the preferred one is taken by another app.
        val candidates = LinkedHashSet<Int>().apply {
            add(saved)
            for (offset in 0 until 16) add(DEFAULT_PORT + offset)
            add(0) // last resort: any free port (the origin changes, previously stored data is not seen)
        }
        for (port in candidates) {
            val candidate = LocalHostServer(
                port = port,
                shell = shell,
                cacheDir = cache,
                // The whole shell, runtime, system image and samples ship inside the APK: never download.
                upstreamBase = null,
                log = { Log.d(TAG, it) },
            )
            try {
                val bound = candidate.start()
                if (bound != saved) preferences.edit().putInt("port", bound).apply()
                if (bound != DEFAULT_PORT) Log.w(TAG, "preferred port unavailable, bound $bound")
                return candidate
            } catch (error: Exception) {
                Log.w(TAG, "cannot bind port $port: ${error.message}")
            }
        }
        return null
    }

    /** Serves the shell from the APK's assets/silike directory. */
    private class AssetShellSource(private val assets: android.content.res.AssetManager) : ShellSource {
        override fun open(path: String): InputStream? = try {
            assets.open("silike/$path")
        } catch (_: Exception) {
            null
        }
    }

    private fun showFatal(message: String) {
        val view = TextView(this).apply {
            text = message
            setTextColor(Color.WHITE)
            textSize = 16f
            gravity = android.view.Gravity.CENTER
            setPadding(48, 48, 48, 48)
        }
        setContentView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    // ---------------------------------------------------------------------------------------------
    // Cross-origin isolation: embedded WebView allowlist, or hand-off to an installed browser
    // ---------------------------------------------------------------------------------------------

    /**
     * Asks the embedded WebView to let [origin] become cross-origin isolated.
     *
     * Stock WebView ignores COOP/COEP for pages loaded in it, so `crossOriginIsolated` stays false
     * and `SharedArrayBuffer` is undefined. androidx.webkit 1.18 exposes Chromium's allowlist
     * (paired with the Document-Isolation-Policy header the local host sends), but only on WebView
     * versions that implement it. Returns false when this WebView cannot do it.
     */
    private fun prepareEmbeddedIsolation(origin: String): Boolean {
        val version = webViewVersion()
        return try {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST)) {
                Log.i(TAG, "WebView $version has no cross-origin isolation allowlist")
                return false
            }
            val profile = ProfileStore.getInstance().getOrCreateProfile(Profile.DEFAULT_PROFILE_NAME)
            val allowlist = LinkedHashSet(profile.getCrossOriginIsolatedAllowlist())
            allowlist.add(origin)
            profile.setCrossOriginIsolatedAllowlist(allowlist)
            Log.i(TAG, "WebView $version cross-origin isolation allowlist: $allowlist")
            true
        } catch (error: Throwable) {
            // UnsupportedOperationException when the provider lacks the feature, RuntimeException when
            // it rejects the profile; either way the page has to run somewhere else.
            Log.w(TAG, "WebView $version cannot isolate $origin: $error")
            false
        }
    }

    private fun webViewVersion(): String =
        WebViewCompat.getCurrentWebViewPackage(this)?.versionName ?: getString(R.string.version_unknown)

    /** Shown while older WebViews cannot host the page: explains the hand-off and offers to reopen it. */
    private fun showHandoff() {
        val pad = (28 * resources.displayMetrics.density).toInt()
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(BACKGROUND)
        }
        column.addView(TextView(this).apply {
            text = getString(R.string.handoff_title)
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 22f)
            setTypeface(typeface, Typeface.BOLD)
            gravity = Gravity.CENTER
        })
        column.addView(TextView(this).apply {
            text = getString(R.string.handoff_body, webViewVersion())
            setTextColor(Color.rgb(0xB8, 0xBD, 0xC9))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setLineSpacing(0f, 1.25f)
            gravity = Gravity.CENTER
            setPadding(0, pad / 2, 0, pad / 2)
        })
        column.addView(Button(this).apply {
            text = getString(R.string.handoff_open)
            isAllCaps = false
            setTextColor(Color.WHITE)
            textSize = 16f
            background = GradientDrawable().apply {
                cornerRadius = 24 * resources.displayMetrics.density
                setColor(Color.rgb(0x2A, 0x2E, 0x3A))
            }
            backgroundTintList = ColorStateList.valueOf(Color.rgb(0x2A, 0x2E, 0x3A))
            setPadding(pad, pad / 2, pad, pad / 2)
            setOnClickListener { handoffOrigin?.let { openExternally(it) } }
        })
        setContentView(column, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    /** Opens the local origin in an installed Chromium-family browser (Chrome first). */
    private fun openExternally(origin: String) {
        val uri = Uri.parse("$origin/")
        for (name in HANDOFF_BROWSERS) {
            if (!isInstalled(name)) continue
            if (launchBrowser(name, uri)) {
                Log.i(TAG, "opened $origin in $name")
                return
            }
        }
        // Any browser the user has installed: the system picks one (or shows its chooser).
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            Log.i(TAG, "opened $origin in the default browser")
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(this, getString(R.string.handoff_no_browser, "$origin/"), Toast.LENGTH_LONG).show()
        }
    }

    private fun isInstalled(packageName: String): Boolean = try {
        @Suppress("DEPRECATION")
        packageManager.getPackageInfo(packageName, 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    }

    private fun launchBrowser(packageName: String, uri: Uri): Boolean {
        // These are the extras androidx.browser's CustomTabsIntent sets: Chrome then shows the page
        // without its address bar or tab strip, in a tab that stays in the browser's history.
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            setPackage(packageName)
            // Custom Tabs ask for a session binder; a null one lets Chrome bind its own service.
            putExtras(Bundle().apply {
                putBinder(EXTRA_CUSTOM_TABS_SESSION, null)
                putInt(EXTRA_CUSTOM_TABS_TOOLBAR_COLOR, BACKGROUND)
            })
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            startActivity(intent)
            true
        } catch (error: Exception) {
            Log.w(TAG, "cannot hand off to $packageName: ${error.message}")
            false
        }
    }

    // ---------------------------------------------------------------------------------------------
    // WebView
    // ---------------------------------------------------------------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(): WebView {
        val debuggable = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        WebView.setWebContentsDebuggingEnabled(debuggable)

        val web = WebView(this)
        web.setBackgroundColor(BACKGROUND)
        web.overScrollMode = View.OVER_SCROLL_NEVER
        web.isVerticalScrollBarEnabled = false
        web.isHorizontalScrollBarEnabled = false
        web.isLongClickable = false
        web.setOnLongClickListener { true }
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
            cacheMode = WebSettings.LOAD_DEFAULT
            textZoom = 100
            // The page is http://127.0.0.1 and every subresource is same-origin; never upgrade to TLS.
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url.toString()
                if (url.startsWith(localOrigin())) return false
                // Leave the local origin only for things like mailto: (Settings > Report a Problem).
                try {
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                } catch (_: ActivityNotFoundException) {
                    // No handler installed: stay on the page.
                }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                pageReady = true
                injectBridge(view)
                if (installWhenReady) {
                    installWhenReady = false
                    triggerPendingInstall()
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // The renderer (which holds the WebAssembly runtime) died, e.g. out of memory.
                // Everything persistent lives on disk, so start the activity over with a fresh WebView.
                Log.w(TAG, "WebView renderer gone (crash=${detail.didCrash()})")
                Toast.makeText(applicationContext, R.string.error_renderer, Toast.LENGTH_LONG).show()
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                if (webView === view) webView = null
                if (!isFinishing && !isDestroyed) recreate()
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                pickFileCallback?.onReceiveValue(null)
                pickFileCallback = filePathCallback
                val picker = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                }
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(picker, REQUEST_PICK_IPA)
                    true
                } catch (error: ActivityNotFoundException) {
                    pickFileCallback = null
                    false
                }
            }
        }
        return web
    }

    private fun localOrigin(): String = "http://${LocalHostServer.LOOPBACK}:${server?.boundPort}/"

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQUEST_PICK_IPA) {
            val callback = pickFileCallback
            pickFileCallback = null
            if (callback == null) return
            val uri = data?.data
            callback.onReceiveValue(if (resultCode == RESULT_OK && uri != null) arrayOf(uri) else null)
            return
        }
        super.onActivityResult(requestCode, resultCode, data)
    }

    // ---------------------------------------------------------------------------------------------
    // Page bridge: back button and IPAs shared with the app
    // ---------------------------------------------------------------------------------------------

    private fun injectBridge(view: WebView) {
        view.evaluateJavascript(BRIDGE_JS, null)
    }

    /**
     * An IPA that Android handed to the app (opened from a file manager or shared from another
     * app) is copied next to the host and the page picks it up exactly as if it were dropped onto it.
     */
    private fun handleIpaIntent(intent: Intent?) {
        // The drop-path bridge only exists in the embedded page; a browser tab has no way to pick it up.
        if (!embedded) return
        val uri: Uri = when (intent?.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
            }
            else -> null
        } ?: return
        Thread {
            try {
                val directory = File(cacheDir, "intent").apply { mkdirs() }
                val target = File(directory, "shared.ipa")
                contentResolver.openInputStream(uri)?.use { input ->
                    target.outputStream().use { output -> input.copyTo(output, 256 * 1024) }
                } ?: return@Thread
                Log.d(TAG, "shared IPA staged: ${target.length()} bytes")
                server?.offerIpa(target)
                runOnUiThread {
                    if (pageReady) triggerPendingInstall() else installWhenReady = true
                }
            } catch (error: Exception) {
                Log.w(TAG, "could not stage the shared IPA: ${error.message}")
            }
        }.start()
    }

    private fun triggerPendingInstall() {
        val view = webView ?: return
        view.evaluateJavascript("window.__silikeInstallFromUrl ? window.__silikeInstallFromUrl('/${LocalHostServer.INTENT_PATH}') : false", null)
    }

    // ---------------------------------------------------------------------------------------------
    // System UI
    // ---------------------------------------------------------------------------------------------

    private fun enterImmersive() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.let { controller ->
                controller.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                controller.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    View.SYSTEM_UI_FLAG_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                )
        }
    }

    /**
     * Back steps back through the web UI first: a dialog is dismissed, a running app is left (and
     * its data saved), and only from Home does Back leave silike.
     */
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        val view = webView
        if (view == null) {
            @Suppress("DEPRECATION")
            super@MainActivity.onBackPressed()
            return
        }
        view.evaluateJavascript("(function(){try{return window.__silikeBack?window.__silikeBack():'exit'}catch(e){return 'exit'}})()") { result ->
            val action = result?.trim()?.trim('"').orEmpty()
            if (action.isEmpty() || action == "exit" || action == "null") {
                @Suppress("DEPRECATION")
                super@MainActivity.onBackPressed()
            }
        }
    }

    companion object {
        private const val TAG = "silike-host"
        private const val DEFAULT_PORT = 38219
        private const val REQUEST_PICK_IPA = 4101
        private val BACKGROUND = Color.rgb(0x08, 0x09, 0x0c)

        /** Browsers that handle COOP/COEP and cross-origin isolation on Android, most common first. */
        private val HANDOFF_BROWSERS = listOf(
            "com.android.chrome",
            "com.microsoft.emmx",
            "com.brave.browser",
            "org.mozilla.firefox",
        )
        private const val EXTRA_CUSTOM_TABS_SESSION = "android.support.customtabs.extra.SESSION"
        private const val EXTRA_CUSTOM_TABS_TOOLBAR_COLOR = "android.support.customtabs.extra.TOOLBAR_COLOR"

        /**
         * Installed into the page once it has loaded. Kept independent from the shell sources so
         * that refreshing the shell never breaks the Android integration.
         */
        private const val BRIDGE_JS = """
(function () {
  if (window.__silikeAndroidBridge) return;
  window.__silikeAndroidBridge = true;
  // Back button: close a dialog, leave a running app, or tell native to exit from Home.
  window.__silikeBack = function () {
    var alertBox = document.getElementById('alert');
    if (alertBox && !alertBox.hidden) {
      var cancel = document.getElementById('alert-cancel');
      if (cancel) cancel.click();
      return 'dismissed';
    }
    var leave = document.getElementById('leave');
    if (leave && !leave.hidden && !leave.disabled) {
      document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}));
      return 'left-app';
    }
    return 'exit';
  };
  // An IPA Android shared with the app: wait until the shell can install, fetch it from the local
  // host and hand it to the page through the same drop path a desktop browser uses.
  window.__silikeInstallFromUrl = async function (url) {
    var deadline = Date.now() + 15 * 60 * 1000;
    var ipa = document.getElementById('ipa');
    while ((!ipa || ipa.disabled) && Date.now() < deadline) {
      await new Promise(function (resolve) { setTimeout(resolve, 250); });
      ipa = document.getElementById('ipa');
    }
    if (!ipa || ipa.disabled) return 'not-ready';
    var response = await fetch(url, {cache: 'no-store'});
    if (!response.ok) return 'unavailable';
    var blob = await response.blob();
    var transfer = new DataTransfer();
    transfer.items.add(new File([blob], 'shared.ipa', {type: 'application/octet-stream'}));
    var drop = new Event('drop', {bubbles: true, cancelable: true});
    Object.defineProperty(drop, 'dataTransfer', {value: transfer});
    document.dispatchEvent(drop);
    return 'installing';
  };
})();
"""
    }
}