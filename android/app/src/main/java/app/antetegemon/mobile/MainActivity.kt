package app.antetegemon.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.Toast

class MainActivity : Activity() {
    companion object {
        private const val PREFS = "antetegemon_settings"
        private const val KEY_SERVER_URL = "server_url"
        private const val FILE_CHOOSER_REQUEST = 7201
        private const val MICROPHONE_REQUEST = 7202
    }

    private lateinit var webView: WebView
    private lateinit var notifications: NativeNotifications
    private var serverUrl: String = ""
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingMediaPermission: PermissionRequest? = null

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.statusBarColor = Color.rgb(16, 19, 27)
        window.navigationBarColor = Color.rgb(21, 25, 35)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

        notifications = NativeNotifications(this)
        webView = WebView(this)
        webView.layoutParams = ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        )

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            mediaPlaybackRequiresUserGesture = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
            if (android.os.Build.VERSION.SDK_INT >= 26) safeBrowsingEnabled = true
        }
        CookieManager.getInstance().setAcceptCookie(true)
        webView.addJavascriptInterface(
            AntetegemonBridge(notifications) { runOnUiThread { promptForServer() } },
            "AntetegemonNative"
        )
        webView.webViewClient = createWebViewClient()
        webView.webChromeClient = createWebChromeClient()
        setContentView(webView)

        serverUrl = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_SERVER_URL, "") ?: ""
        if (serverUrl.isBlank()) promptForServer()
        else loadServer(serverUrl)
    }

    private fun createWebViewClient() = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val target = request.url
            val base = Uri.parse(serverUrl)
            val sameOrigin = target.scheme == "https" &&
                target.host.equals(base.host, ignoreCase = true) &&
                target.port == base.port
            if (sameOrigin) return false

            return try {
                startActivity(Intent(Intent.ACTION_VIEW, target))
                true
            } catch (_: Exception) {
                Toast.makeText(this@MainActivity, "Não foi possível abrir este link.", Toast.LENGTH_SHORT).show()
                true
            }
        }

        override fun onReceivedError(
            view: WebView,
            request: WebResourceRequest,
            error: WebResourceError
        ) {
            if (request.isForMainFrame) {
                Toast.makeText(
                    this@MainActivity,
                    "Falha de conexão. Confira o endereço e se o servidor está ligado.",
                    Toast.LENGTH_LONG
                ).show()
            }
        }
    }

    private fun createWebChromeClient() = object : WebChromeClient() {
        override fun onShowFileChooser(
            webView: WebView,
            callback: ValueCallback<Array<Uri>>,
            params: FileChooserParams
        ): Boolean {
            filePathCallback?.onReceiveValue(null)
            filePathCallback = callback

            val accepted = params.acceptTypes
                .flatMap { it.split(",") }
                .map { it.trim() }
                .filter { it.isNotEmpty() }

            val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = accepted.firstOrNull() ?: "*/*"
                if (accepted.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, accepted.toTypedArray())
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
            }

            return try {
                startActivityForResult(Intent.createChooser(intent, "Selecionar arquivo"), FILE_CHOOSER_REQUEST)
                true
            } catch (_: Exception) {
                filePathCallback = null
                callback.onReceiveValue(null)
                false
            }
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            runOnUiThread {
                val origin = Uri.parse(serverUrl)
                val requestHost = request.origin.host
                val isTrustedOrigin = request.origin.scheme == "https" &&
                    requestHost.equals(origin.host, ignoreCase = true)
                val onlyMicrophone = request.resources.isNotEmpty() &&
                    request.resources.all { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }

                if (!isTrustedOrigin || !onlyMicrophone) {
                    request.deny()
                    return@runOnUiThread
                }

                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                } else {
                    pendingMediaPermission?.deny()
                    pendingMediaPermission = request
                    requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), MICROPHONE_REQUEST)
                }
            }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (pendingMediaPermission == request) pendingMediaPermission = null
        }
    }

    private fun promptForServer() {
        val input = EditText(this).apply {
            hint = "https://seu-endereco.trycloudflare.com"
            setSingleLine(true)
            setText(serverUrl)
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
            setPadding(40, 28, 40, 28)
        }
        val dialog = AlertDialog.Builder(this)
            .setTitle("Conectar ao Antetegemon")
            .setMessage("Cole o endereço HTTPS onde seu servidor Antetegemon está disponível.")
            .setView(input)
            .setPositiveButton("Conectar", null)
            .setNegativeButton("Cancelar", null)
            .create()
        dialog.setCancelable(false)
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val value = input.text.toString().trim().trimEnd('/')
                val uri = runCatching { Uri.parse(value) }.getOrNull()
                if (uri == null || uri.scheme != "https" || uri.host.isNullOrBlank() || uri.userInfo != null) {
                    input.error = "Use um endereço HTTPS válido."
                    return@setOnClickListener
                }
                dialog.dismiss()
                loadServer(value)
            }
            dialog.getButton(AlertDialog.BUTTON_NEGATIVE).setOnClickListener {
                if (serverUrl.isBlank()) finish() else dialog.dismiss()
            }
        }
        dialog.show()
    }

    private fun loadServer(value: String) {
        val normalized = value.trim().trimEnd('/')
        val uri = Uri.parse(normalized)
        if (uri.scheme != "https" || uri.host.isNullOrBlank()) {
            promptForServer()
            return
        }
        serverUrl = normalized
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_SERVER_URL, serverUrl).apply()
        webView.loadUrl(serverUrl)
        notifications.askPermissionIfNeeded()
    }

    @Deprecated("Deprecated by Android; retained for WebView file chooser compatibility")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != FILE_CHOOSER_REQUEST) return
        val callback = filePathCallback ?: return
        filePathCallback = null
        val results = if (resultCode == RESULT_OK && data != null) {
            val clip = data.clipData
            when {
                clip != null -> Array(clip.itemCount) { index -> clip.getItemAt(index).uri }
                data.data != null -> arrayOf(data.data!!)
                else -> null
            }
        } else null
        callback.onReceiveValue(results)
    }

    @Deprecated("Deprecated by Android; permission callback required by WebView")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == MICROPHONE_REQUEST) {
            val request = pendingMediaPermission
            pendingMediaPermission = null
            if (request != null) {
                val granted = grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }
                if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                else request.deny()
            }
        }
    }

    @Deprecated("Deprecated Android callback retained for compatibility")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack()
        else super.onBackPressed()
    }

    override fun onDestroy() {
        if (::webView.isInitialized) {
            webView.stopLoading()
            webView.removeJavascriptInterface("AntetegemonNative")
            webView.destroy()
        }
        super.onDestroy()
    }
}
