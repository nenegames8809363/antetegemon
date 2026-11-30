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
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

class MainActivity : Activity() {
    companion object {
        private const val PREFS = "antetegemon_settings"
        private const val KEY_SERVER_URL = "server_url"
        private const val FILE_CHOOSER_REQUEST = 7201
        private const val MICROPHONE_REQUEST = 7202
        private const val FALLBACK_SERVER = "https://los-prefers-yacht-dairy.trycloudflare.com"
    }

    private lateinit var webView: WebView
    private lateinit var notifications: NativeNotifications
    private var serverUrl: String = ""
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var pendingMediaPermission: PermissionRequest? = null
    private var resolvingServer = false
    private var lastDiscoveryAt = 0L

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
            AntetegemonBridge(
                notifications,
                { runOnUiThread { promptForServer() } },
                { runOnUiThread { connectAutomatically(force = true) } }
            ),
            "AntetegemonNative"
        )
        webView.webViewClient = createWebViewClient()
        webView.webChromeClient = createWebChromeClient()
        setContentView(webView)

        serverUrl = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_SERVER_URL, "") ?: ""
        connectAutomatically()
    }

    private fun registryUrl(): String {
        return try {
            assets.open("server-registry-url.txt").bufferedReader().use { it.readText().trim() }
        } catch (_: Exception) { "" }
    }

    private fun httpGet(url: String): String? {
        var connection: HttpURLConnection? = null
        return try {
            connection = URL(url).openConnection() as HttpURLConnection
            connection.connectTimeout = 6500
            connection.readTimeout = 6500
            connection.requestMethod = "GET"
            connection.setRequestProperty("Cache-Control", "no-cache, no-store")
            connection.setRequestProperty("Pragma", "no-cache")
            if (connection.responseCode !in 200..299) return null
            connection.inputStream.bufferedReader().use { it.readText() }
        } catch (_: Exception) {
            null
        } finally {
            connection?.disconnect()
        }
    }

    private fun isServerHealthy(candidate: String): Boolean {
        if (!isValidHttps(candidate)) return false
        return httpGet("${candidate.trimEnd('/')}/api/health")?.let {
            runCatching { JSONObject(it).optString("status") == "online" }.getOrDefault(false)
        } ?: false
    }

    private fun isValidHttps(value: String): Boolean {
        val uri = runCatching { Uri.parse(value.trim().trimEnd('/')) }.getOrNull() ?: return false
        return uri.scheme == "https" && !uri.host.isNullOrBlank() && uri.userInfo == null
    }

    private fun connectAutomatically(force: Boolean = false) {
        if (resolvingServer) return
        val now = System.currentTimeMillis()
        if (!force && now - lastDiscoveryAt < 12_000L) return
        lastDiscoveryAt = now
        resolvingServer = true
        Toast.makeText(this, "Localizando seu servidor Antetegemon...", Toast.LENGTH_SHORT).show()
        thread(name = "AntetegemonServerDiscovery") {
            var discovered = ""
            val registry = registryUrl()
            if (isValidHttps(registry)) {
                val raw = httpGet(registry + (if (registry.contains("?")) "&" else "?") + "nocache=" + System.currentTimeMillis())
                val candidate = runCatching { JSONObject(raw ?: "{}").optString("url") }.getOrDefault("").trimEnd('/')
                if (isServerHealthy(candidate)) discovered = candidate
            }
            if (discovered.isBlank() && serverUrl.isNotBlank() && isServerHealthy(serverUrl)) discovered = serverUrl
            if (discovered.isBlank() && isServerHealthy(FALLBACK_SERVER)) discovered = FALLBACK_SERVER
            runOnUiThread {
                resolvingServer = false
                if (discovered.isNotBlank()) {
                    loadServer(discovered)
                } else {
                    showConnectionError()
                }
            }
        }
    }

    private fun showConnectionError() {
        AlertDialog.Builder(this)
            .setTitle("Servidor não encontrado")
            .setMessage("O app procurou o endereço atualizado no registro do GitHub, tentou o último endereço salvo e o endereço de reserva. Confira se o Termux está com o servidor e o túnel ligados.")
            .setPositiveButton("Tentar novamente") { _, _ -> connectAutomatically() }
            .setNeutralButton("Configurar manualmente") { _, _ -> promptForServer() }
            .setNegativeButton("Fechar", null)
            .show()
    }

    private fun createWebViewClient() = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val target = request.url
            val base = Uri.parse(serverUrl)
            val sameOrigin = target.scheme == "https" &&
                target.host.equals(base.host, ignoreCase = true) && target.port == base.port
            if (sameOrigin) return false
            return try {
                startActivity(Intent(Intent.ACTION_VIEW, target))
                true
            } catch (_: Exception) {
                Toast.makeText(this@MainActivity, "Não foi possível abrir este link.", Toast.LENGTH_SHORT).show()
                true
            }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) {
                Toast.makeText(this@MainActivity, "Falha de conexão. Procurando o endereço atualizado...", Toast.LENGTH_LONG).show()
                connectAutomatically(force = true)
            }
        }
    }

    private fun createWebChromeClient() = object : WebChromeClient() {
        override fun onShowFileChooser(webView: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            filePathCallback?.onReceiveValue(null)
            filePathCallback = callback
            val accepted = params.acceptTypes.flatMap { it.split(",") }.map { it.trim() }.filter { it.isNotEmpty() }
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
                val trusted = request.origin.scheme == "https" && request.origin.host.equals(origin.host, ignoreCase = true)
                val onlyMicrophone = request.resources.isNotEmpty() && request.resources.all { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
                if (!trusted || !onlyMicrophone) { request.deny(); return@runOnUiThread }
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
            .setMessage("A descoberta automática falhou. Você pode informar um endereço HTTPS temporário.")
            .setView(input)
            .setPositiveButton("Conectar", null)
            .setNegativeButton("Cancelar", null)
            .create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val value = input.text.toString().trim().trimEnd('/')
                if (!isValidHttps(value)) { input.error = "Use um endereço HTTPS válido."; return@setOnClickListener }
                dialog.dismiss()
                loadServer(value)
            }
        }
        dialog.show()
    }

    private fun loadServer(value: String) {
        val normalized = value.trim().trimEnd('/')
        if (!isValidHttps(normalized)) { showConnectionError(); return }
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
            when { clip != null -> Array(clip.itemCount) { index -> clip.getItemAt(index).uri }; data.data != null -> arrayOf(data.data!!); else -> null }
        } else null
        callback.onReceiveValue(results)
    }

    @Deprecated("Deprecated Android callback retained for compatibility")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == MICROPHONE_REQUEST) {
            val request = pendingMediaPermission
            pendingMediaPermission = null
            if (request != null) {
                val granted = grantResults.isNotEmpty() && grantResults.all { it == PackageManager.PERMISSION_GRANTED }
                if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) else request.deny()
            }
        }
    }

    @Deprecated("Deprecated Android callback retained for compatibility")
    override fun onBackPressed() {
        if (::webView.isInitialized && webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        if (::webView.isInitialized) { webView.stopLoading(); webView.destroy() }
        super.onDestroy()
    }
}
