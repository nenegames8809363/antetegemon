# Antetegemon Android client

This Android app is a native Kotlin WebView client for the existing Antetegemon server. It does **not** host the Node.js backend. The backend remains on the Android phone running Termux; this APK connects to its HTTPS address (for example, the current Cloudflare Quick Tunnel URL).

## First launch

1. Start the Antetegemon server and Cloudflare Tunnel in Termux.
2. Install `app-debug.apk` from the GitHub Actions artifact.
3. On first launch, paste the current `https://...trycloudflare.com` address.
4. If the Quick Tunnel URL changes after restarting `cloudflared`, use the app menu and choose **Alterar endereço do servidor**.

Only HTTPS URLs are accepted. The app keeps the server URL in private app preferences. It does not need a GitHub token, Firebase file, signing key, or any GitHub Secret to build a debug APK.

## Native Android modules in this build

- `MainActivity.kt`: WebView container, HTTPS-origin restriction, file picker, server URL preference, and WebView media permission handling.
- `AntetegemonBridge.kt`: a small JavaScript bridge exposed to the configured server origin.
- `NativeNotifications.kt`: Android notification channel and runtime permission handling. The web client uses this bridge for local notifications while its Socket.IO page is still running in the background.

Microphone permission is used by the existing web audio recorder when the WebView requests `getUserMedia`. The WebView file chooser supports the existing image/audio upload inputs.

## Build locally

From this `android/` directory with JDK 17, Android SDK 36, and Gradle 9.6.0 installed:

```sh
gradle :app:assembleDebug
```

The debug APK is written to:

```text
app/build/outputs/apk/debug/app-debug.apk
```

GitHub Actions performs this build automatically when Android project files change on `main`, or when manually started from the Actions tab.

## Important feature status

This APK wraps the **existing v2 web application**. The current backend supports registration/login, direct and group chats, text messages, image/audio uploads up to 20 MB, Socket.IO message updates, and appearance preferences. This Android wrapper adds the native file picker, microphone permission bridge, and foreground-WebView local notification bridge.

The following features are **not implemented by this build** and must not be advertised as available yet: message reactions, replies, typing indicators, sent/delivered/read receipts, user message editing, user-side message deletion, profile photo upload, message-history search, remote/background push notifications, voice calls, and end-to-end encryption. In particular, HTTPS protects network transport but does not provide end-to-end encryption; current message content is stored by the server in its JSON database.

The notification bridge is not an FCM/push service. Android may pause WebView networking while the app is backgrounded, so notifications are not guaranteed when the app is closed or suspended. True reliable push needs a push provider and server-side delivery integration. Voice calls need a WebRTC client, signaling events, and STUN/TURN configuration. End-to-end encryption needs a reviewed key-exchange and message-encryption protocol shared by the web client and server.
