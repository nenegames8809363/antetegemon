package app.antetegemon.mobile

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build

/** Local Android notifications requested by the WebView messenger. */
class NativeNotifications(private val activity: Activity) {
    companion object {
        const val CHANNEL_ID = "antetegemon_messages"
        const val REQUEST_CODE = 4102
    }

    init {
        val manager = activity.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Mensagens do Antetegemon",
            NotificationManager.IMPORTANCE_DEFAULT
        ).apply {
            description = "Avisos de novas mensagens recebidas"
        }
        manager.createNotificationChannel(channel)
    }

    fun askPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= 33 &&
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            activity.requestPermissions(
                arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                REQUEST_CODE
            )
        }
    }

    fun show(sender: String, preview: String) {
        activity.runOnUiThread {
            if (Build.VERSION.SDK_INT >= 33 &&
                activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            ) {
                askPermissionIfNeeded()
                return@runOnUiThread
            }

            val manager = activity.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val notification = Notification.Builder(activity, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_dialog_email)
                .setContentTitle(sender.take(64).ifBlank { "Nova mensagem" })
                .setContentText(preview.take(140).ifBlank { "Você recebeu uma mensagem." })
                .setAutoCancel(true)
                .build()
            manager.notify((System.currentTimeMillis() and 0x7fffffff).toInt(), notification)
        }
    }
}
