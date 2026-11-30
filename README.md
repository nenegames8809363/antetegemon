# Antetegemon 2.0 — Android + Termux

Mensageiro auto-hospedado com mensagens privadas e em grupo, fotos, áudios, painel administrativo e console Python. O celular funciona como servidor; o Cloudflare Tunnel fornece um endereço HTTPS temporário.

## Instalação / atualização

Pare as sessões antigas do Node e do `cloudflared` com `Ctrl+C` antes de atualizar. Entre na pasta onde está o `server.js` antigo. Faça backup dos dados antes de substituir os arquivos:

```sh
cd ~/antetegemon/antetegemon
BACKUP="$HOME/antetegemon-backup-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$BACKUP"
[ -d data ] && cp -a data "$BACKUP/"
[ -d uploads ] && cp -a uploads "$BACKUP/"
```

Extraia o ZIP novo **dentro desta pasta**, substituindo os arquivos do aplicativo. O ZIP não contém `data/`, `uploads/` nem `logs/`; portanto, contas, conversas e chaves antigas não são sobrescritas.

Depois execute:

```sh
bash start.sh
```

O script instala dependências Node se necessário, inicia o servidor, cria um Cloudflare Quick Tunnel, mostra o endereço público e inicia o console Python. `Ctrl+C` encerra os processos iniciados pelo script.

## Endereços

- App: `https://SEU-ENDERECO.trycloudflare.com`
- Painel administrativo: `https://SEU-ENDERECO.trycloudflare.com/admin`
- Console Python: janela atual do Termux, com prompt `ante>`
- Servidor local: `http://127.0.0.1:3000`

O endereço Quick Tunnel muda quando um novo túnel é criado. A sessão do `cloudflared` e o servidor precisam permanecer ativos. O Android pode suspender processos em segundo plano; desative a otimização de bateria do Termux e mantenha o aparelho carregado.

## Administração

Na primeira inicialização, o script exibe uma senha administrativa aleatória. Ela também fica em `data/admin-password.txt`, com permissões privadas. Não compartilhe esse arquivo nem a pasta `data/`.

Painel web `/admin`: visualizar estatísticas, contas, conversas e logs; banir/desbanir e excluir contas; apagar mensagens; limpar ou excluir conversas.

Console Python: digite `help` para ver os comandos disponíveis. Os comandos incluem `stats`, `users`, `chats`, `ban`, `unban`, `deluser`, `delmsg`, `clearchat` e `delchat`. O console acompanha novos eventos do log enquanto está aberto.

## Armazenamento

- `data/database.json`: contas, hashes de senha, conversas, mensagens e metadados de mídia.
- `data/secret.key`: chave privada para sessões.
- `data/admin-password.txt`: senha administrativa inicial.
- `uploads/`: arquivos de foto e áudio, com nomes aleatórios.
- `logs/antetegemon.log`: eventos em JSON por linha; rotaciona em 5 MB para `antetegemon.log.1`.
- `logs/runtime.log`: saída do processo Node.
- `logs/tunnel.log`: saída do Cloudflare Tunnel.

As senhas das contas são derivadas com `scrypt` e salt individual. Senhas, tokens e texto privado das mensagens não são copiados para o log de eventos. O histórico de conversas permanece no banco de dados.

## Limites e formatos

- Texto: até 4.000 caracteres por mensagem.
- Fotos e áudios: até 20 MB por arquivo.
- Fotos: JPEG, PNG, WebP, GIF, AVIF e HEIC/HEIF.
- Áudios: WebM, Ogg, MP4/M4A, MP3, WAV, AAC e 3GP.
- Gravação de áudio depende da permissão de microfone e do suporte do navegador a `MediaRecorder`.
- Uploads são servidos somente a usuários autenticados que participem da conversa correspondente.

## Limitações importantes

Esta é uma versão experimental para uso pessoal/testes, não um serviço de produção. Não possui criptografia ponta a ponta, chamadas de voz/vídeo, recuperação de senha, moderação automatizada, alta disponibilidade nem backups automáticos externos. O Quick Tunnel não oferece garantia de disponibilidade e seu URL é público; qualquer pessoa que conheça o endereço pode tentar criar uma conta. Use apenas senhas exclusivas e contas de teste enquanto estiver avaliando o servidor.

Faça backup periódico de **data/** e **uploads/**. Para restaurar, pare o servidor e devolva essas pastas ao projeto.

## Cliente Android e compilação automática

O projeto `android/` contém um cliente nativo Kotlin baseado em WebView. Ele se conecta por HTTPS ao servidor que continua rodando no Termux; o APK não substitui nem hospeda o backend Node.js. No primeiro início do aplicativo, informe o endereço HTTPS atual do Cloudflare Tunnel. Como o Quick Tunnel troca de endereço quando é recriado, atualize-o pelo menu do aplicativo quando isso acontecer.

O workflow `.github/workflows/android-apk.yml` compila o APK de depuração em cada push na branch `main` que altere `android/` ou o próprio workflow, além de permitir execução manual. Para baixar, abra **Actions**, entre na execução mais recente e baixe o artefato `antetegemon-debug-apk`.

O cliente Android adiciona seleção nativa de arquivos, permissão de microfone para o gravador web existente e uma ponte de notificações locais enquanto a página Socket.IO continua ativa. Isso não equivale a notificações push confiáveis em segundo plano.

**Estado das funções:** esta integração não implementa reações, respostas, indicador de digitação, recibos de entrega/leitura, edição/exclusão pelo usuário, foto de perfil, pesquisa de histórico, chamadas de voz ou criptografia ponta a ponta. HTTPS protege o transporte, mas as mensagens atuais continuam armazenadas pelo servidor sem E2EE. Consulte `android/README.md` antes de distribuir o APK.
