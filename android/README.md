# Antetegemon Android 4.0

O aplicativo é um cliente nativo em Kotlin com WebView. O servidor Node.js continua rodando no Termux do celular que hospeda o Antetegemon; o APK não hospeda o backend.

## Conexão automática

O workflow do GitHub cria `server-registry-url.txt` dentro dos assets durante a compilação. Na inicialização, o app consulta esse registro público do repositório, lê `server.json`, testa `/api/health` e conecta ao endereço ativo. Se o registro falhar, tenta a última URL salva e a URL de reserva configurada no app.

O Termux precisa estar autenticado no GitHub CLI (`gh auth login`) e o repositório público precisa estar com `origin` configurado. O `start.sh` publica somente `server.json` a cada novo Quick Tunnel. Nenhum token é embutido no APK.

Quick Tunnels do Cloudflare usam subdomínios aleatórios e temporários. Para um hostname permanente, é necessário um domínio próprio e um Named Tunnel.

## Módulos Kotlin

- `MainActivity.kt`: descoberta automática do endereço, validação HTTPS, WebView, seletor de arquivos e permissões de microfone.
- `AntetegemonBridge.kt`: ponte JavaScript limitada a notificações nativas e configurações de servidor.
- `NativeNotifications.kt`: canal de notificações e permissão Android.

## Build local

Com JDK 17, Android SDK 36 e Gradle 9.6.0:

```sh
gradle :app:assembleDebug
```

O APK fica em `app/build/outputs/apk/debug/app-debug.apk`. No uso normal, prefira GitHub Actions: ele também injeta a URL correta do registro.

## Limitações

O WebView usa o frontend remoto servido pelo backend. WebRTC suporta chamadas de voz entre duas contas em conversa privada; o STUN padrão não garante conexão em toda rede, e algumas operadoras exigem TURN. Notificações Web Push dependem de suporte do navegador; no Android, o bridge fornece avisos locais enquanto a página do app está ativa. Push confiável após o app ser encerrado exigiria uma integração nativa FCM configurada pelo proprietário.
