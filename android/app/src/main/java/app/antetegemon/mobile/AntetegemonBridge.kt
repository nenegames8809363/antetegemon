package app.antetegemon.mobile

import android.webkit.JavascriptInterface

/** Small, deliberately limited bridge exposed to the configured HTTPS origin. */
class AntetegemonBridge(
    private val notifications: NativeNotifications,
    private val changeServer: () -> Unit
) {
    @JavascriptInterface
    fun notifyMessage(sender: String, preview: String) {
        notifications.show(sender, preview)
    }

    @JavascriptInterface
    fun openServerSettings() {
        changeServer()
    }

    @JavascriptInterface
    fun getClientVersion(): String = "3.0.0"
}
