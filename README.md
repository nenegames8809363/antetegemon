# Antetegemon 4.0

Mensageiro self-hosted para Termux/Android com cliente web e app Android WebView.

## Estrutura do repositório

- `server.js`: servidor Node.js; continua sendo a entrada de `npm start`.
- `start.sh`: inicialização do servidor e do túnel no Termux; invoca o console operacional em `tools/`.
- `tools/admin_console.py`: comandos administrativos locais, agrupados fora dos arquivos de entrada do servidor.
- `public/`: cliente web e recursos estáticos servidos pela aplicação.
- `android/`: projeto Android e fluxo de compilação do APK.
- `server.json`: registro público do endereço atual, mantido na raiz para a descoberta do servidor pelo app.

## Recursos

- Contas com senha derivada via scrypt; sessão por cookie HttpOnly.
- Conversas privadas e grupos; mensagens de texto, fotos e áudios até 20 MB.
- Respostas, reações por emoji, edição/exclusão de mensagens próprias.
- Indicador de digitação, status enviada/entregue/lida e pesquisa por conversas/mensagens.
- Perfil com foto, nome, bio e cor de destaque; temas e interface compacta.
- Web Push em navegadores compatíveis e avisos locais no app Android enquanto a sessão está ativa.
- Chamadas de voz individuais via WebRTC, com sinalização pelo Socket.IO.
- Banco JSON criptografado em repouso com AES-256-GCM. A senha de cada conta continua derivada com scrypt.
- App Android que encontra o túnel pelo `server.json` público do repositório, sem pedir o link a cada abertura.
- APK debug compilado pelo GitHub Actions.

## Atualização do servidor existente

**Pare o servidor antigo com Ctrl+C. Faça backup da pasta `data/` inteira e de `uploads/` antes de atualizar.** A pasta `data/` contém `secret.key`, que é necessária para abrir o banco criptografado. Não publique nem envie esses backups ao GitHub.

```bash
cd ~/antetegemon/antetegemon
mkdir -p "$HOME/antetegemon-backup"
cp -a data uploads "$HOME/antetegemon-backup/" 2>/dev/null || true
```

Extraia o ZIP atualizado por cima da pasta atual, preservando `data/` e `uploads/`, então inicie:

```bash
bash start.sh
```

No primeiro início da versão 4, um `database.json` antigo em texto é migrado automaticamente para um envelope AES-256-GCM. Mantenha `data/secret.key` e o backup offline. Se perder essa chave, o banco criptografado não poderá ser lido.

## Descoberta automática do servidor

1. O workflow do GitHub embute no APK a URL `raw.githubusercontent.com/<owner>/<repo>/<branch>/server.json`.
2. `start.sh` cria o Quick Tunnel, grava a URL atual em `server.json` e tenta publicar somente esse arquivo no branch atual do repositório.
3. Ao abrir, o APK lê o registro, testa `/api/health` e carrega a URL válida. Se o Socket.IO ficar desconectado por alguns segundos, o cliente Android faz nova descoberta automaticamente. Se o registro não responder, tenta o endereço salvo e a URL de reserva `https://los-prefers-yacht-dairy.trycloudflare.com`.

Para publicar o registro automaticamente, o repositório precisa ser público, ter `origin` apontando para GitHub e o Termux precisa ter GitHub CLI autenticado (`gh auth login`). O script não coloca token no APK nem no código. Se o push falhar, o app só poderá usar o último endereço publicado/salvo.

**Limite Cloudflare:** Quick Tunnels escolhem um subdomínio aleatório e temporário; não é possível forçar ou reservar um hostname `trycloudflare.com`. O `server.json` resolve a rotação do endereço, mas depende de o Termux conseguir atualizar o arquivo no GitHub. Para um hostname permanente, é necessário um domínio próprio e um Named Tunnel configurado no Cloudflare.

## Chamadas de voz

Chamadas são entre duas pessoas em conversa privada. O projeto inclui STUN público de exemplo. Algumas redes móveis/roteadores bloqueiam a conexão direta; para maior compatibilidade, configure credenciais de um servidor TURN confiável como variáveis de ambiente no Termux, sem gravá-las no repositório:

```bash
export TURN_URL='turn:SEU_SERVIDOR:3478?transport=udp'
export TURN_USERNAME='SEU_USUARIO'
export TURN_CREDENTIAL='SUA_CREDENCIAL'
```

Depois inicie `bash start.sh` no mesmo shell. O TURN pode ser um serviço pago. Sem TURN, chamadas podem não conectar em algumas operadoras/redes.

## Notificações

No painel de personalização, ative **Notificações push** em navegadores compatíveis. O app Android tenta mostrar notificações locais quando recebe eventos com a WebView ativa. Push nativo garantido após o processo Android ser encerrado exigiria integração FCM própria e configuração de projeto Firebase; não é prometido por esta versão.

## Segurança e limites importantes

- HTTPS do Cloudflare protege o tráfego entre cliente e túnel.
- `data/database.json`, novos anexos de imagem/áudio e novas fotos de perfil ficam criptografados em repouso com AES-256-GCM usando `data/secret.key`. Anexos antigos criados antes da versão 4 continuam no formato anterior até serem removidos; não são convertidos automaticamente.
- **Isto não é criptografia ponta a ponta (E2EE).** O servidor precisa processar mensagens para pesquisa, armazenamento e administração e, portanto, o operador do servidor ainda pode acessar o conteúdo. Não use para guardar informações altamente sensíveis.
- Chamadas WebRTC criptografam o transporte de mídia entre os participantes, mas a sinalização passa pelo servidor.
- Não coloque `data/`, `uploads/`, `logs/`, senhas, `.env`, credenciais TURN, tokens, chaves privadas ou arquivos de assinatura Android no repositório público.
- O banco JSON é adequado para uso pessoal/testes com baixo volume, não para muitos usuários simultâneos.

## Compilar APK

Envie as mudanças para o branch `main`. Em GitHub → Actions → **Build Antetegemon Android APK**, baixe o artefato `antetegemon-debug-apk`. O APK debug é assinado automaticamente com a chave de debug do Gradle.

## Atualizar dependências do servidor

`start.sh` executa `npm install --omit=dev --no-audit --no-fund` quando detectar dependências ausentes, incluindo `web-push`.
