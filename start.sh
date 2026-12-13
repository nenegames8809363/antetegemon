#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail
umask 077
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
cd "$ROOT"

SERVER_PID=""
TUNNEL_PID=""
cleanup() {
  set +e
  if [ -n "$TUNNEL_PID" ] && kill -0 "$TUNNEL_PID" 2>/dev/null; then
    kill "$TUNNEL_PID" 2>/dev/null
    wait "$TUNNEL_PID" 2>/dev/null
  fi
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null
    wait "$SERVER_PID" 2>/dev/null
  fi
}
on_interrupt() {
  echo
  echo "Encerrando Antetegemon e Cloudflare Tunnel..."
  cleanup
  exit 0
}
trap cleanup EXIT
trap on_interrupt INT TERM

mkdir -p data uploads logs
chmod 700 data uploads logs 2>/dev/null || true

missing=""
for cmd in node npm python cloudflared curl git; do
  if ! command -v "$cmd" >/dev/null 2>&1; then missing="$missing $cmd"; fi
done
if [ -n "$missing" ]; then
  echo "Dependências necessárias ausentes:$missing"
  if command -v pkg >/dev/null 2>&1; then
    echo "Instalando dependências pelo Termux..."
    pkg update -y
    pkg install -y nodejs-lts python cloudflared curl git
  else
    echo "Instale Node.js, Python, cloudflared, curl e git e execute novamente."
    exit 1
  fi
fi
if ! command -v gh >/dev/null 2>&1; then
  echo "Aviso: GitHub CLI (gh) não está instalado. O servidor funcionará, mas o registro automático do túnel não será publicado."
  echo "Instale com 'pkg install gh' e autentique com 'gh auth login'."
fi

if curl -fsS --max-time 2 http://127.0.0.1:3000/api/health >/dev/null 2>&1; then
  echo "Já existe um servidor respondendo na porta 3000."
  echo "Pare a sessão antiga do Antetegemon (Ctrl+C) antes de iniciar este script."
  exit 1
fi

if [ ! -d node_modules/express ] || [ ! -d node_modules/multer ] || [ ! -d node_modules/web-push ]; then
  echo "Instalando dependências do Antetegemon..."
  npm install --omit=dev --no-audit --no-fund
fi

HAD_ADMIN_PASSWORD=0
[ -f data/admin-password.txt ] && HAD_ADMIN_PASSWORD=1

echo "Iniciando Antetegemon..."
node server.js >> logs/runtime.log 2>&1 &
SERVER_PID=$!

ready=0
for ((i=0; i<30; i++)); do
  if curl -fsS --max-time 2 http://127.0.0.1:3000/api/health >/dev/null 2>&1; then ready=1; break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [ "$ready" -ne 1 ]; then
  echo "O servidor não iniciou. Últimas linhas do log:"
  tail -n 35 logs/runtime.log 2>/dev/null || true
  exit 1
fi

echo "Iniciando Cloudflare Tunnel..."
: > logs/tunnel.log
cloudflared tunnel --url http://127.0.0.1:3000 --no-autoupdate >> logs/tunnel.log 2>&1 &
TUNNEL_PID=$!
PUBLIC_URL=""
for ((i=0; i<45; i++)); do
  PUBLIC_URL="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' logs/tunnel.log 2>/dev/null | tail -n 1 || true)"
  if [ -n "$PUBLIC_URL" ]; then break; fi
  if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [ -z "$PUBLIC_URL" ]; then
  echo "Não consegui obter um endereço trycloudflare.com. Veja logs/tunnel.log."
  tail -n 35 logs/tunnel.log 2>/dev/null || true
  exit 1
fi

# Publica o endereço atual no server.json do repositório GitHub. O APK lê esse
# arquivo ao iniciar, então não precisa pedir o link ao usuário.
publish_server_registry() {
  local remote branch repo_path
  remote="$(git remote get-url origin 2>/dev/null || true)"
  branch="$(git branch --show-current 2>/dev/null || true)"
  [ -n "$branch" ] || branch="main"
  repo_path=""
  case "$remote" in
    https://github.com/*) repo_path="${remote#https://github.com/}" ;;
    git@github.com:*) repo_path="${remote#git@github.com:}" ;;
    ssh://git@github.com/*) repo_path="${remote#ssh://git@github.com/}" ;;
  esac
  repo_path="${repo_path%.git}"
  if [ -z "$repo_path" ] || [ "$repo_path" = "$remote" ]; then
    echo "Aviso: repositório GitHub não detectado; o app usará o último endereço salvo ou a URL de reserva."
    return 0
  fi
  if ! command -v gh >/dev/null 2>&1; then
    echo "Aviso: instale GitHub CLI com 'pkg install gh' para publicar o registro automático."
    return 0
  fi
  if ! gh auth status >/dev/null 2>&1; then
    echo "Aviso: GitHub CLI não está autenticado. Execute 'gh auth login' uma vez para ativar a descoberta automática."
    return 0
  fi
  # Não faça um commit automático junto com outros arquivos que o usuário já
  # deixou staged: isso evita publicar por acidente mudanças ou dados locais.
  if ! git diff --cached --quiet; then
    echo "Aviso: há alterações já preparadas no Git. Faça o commit/push delas antes; não vou publicar o registro nesta execução."
    return 0
  fi
  gh auth setup-git >/dev/null 2>&1 || true
  python - "$PUBLIC_URL" <<'PYREG'
import json, sys, time
with open('server.json', 'w', encoding='utf-8') as file:
    json.dump({'url': sys.argv[1], 'updatedAt': int(time.time())}, file)
    file.write('\n')
PYREG
  git add server.json
  if ! git diff --cached --quiet; then
    git -c user.name="Antetegemon Tunnel" -c user.email="antetegemon@users.noreply.github.com" commit -m "Update Antetegemon server endpoint" >/dev/null || true
  fi
  if git push origin "$branch" >/dev/null 2>&1; then
    echo "Registro automático publicado no GitHub ($repo_path)."
  else
    echo "Aviso: não consegui atualizar server.json no GitHub. O app tentará o endereço anterior."
  fi
}
connected=0
for ((i=0; i<30; i++)); do
  if grep -q "Registered tunnel connection" logs/tunnel.log 2>/dev/null; then connected=1; break; fi
  if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then break; fi
  sleep 1
done
if [ "$connected" -ne 1 ]; then
  echo "O endereço foi criado, mas o túnel não confirmou a conexão. Veja logs/tunnel.log."
  tail -n 35 logs/tunnel.log 2>/dev/null || true
  exit 1
fi
publish_server_registry

echo
echo "=============================================="
echo " ANTETEGEMON 4.0 · SERVIDOR INICIADO"
echo "=============================================="
echo "App:     $PUBLIC_URL"
echo "Admin:   $PUBLIC_URL/admin"
echo "Local:   http://127.0.0.1:3000"
if [ "$HAD_ADMIN_PASSWORD" -eq 0 ] && [ -f data/admin-password.txt ]; then
  echo
  echo "SENHA ADMINISTRATIVA (guarde em local privado):"
  cat data/admin-password.txt
fi
echo
echo "O APK consulta automaticamente server.json no GitHub ao abrir.
Console Python iniciado. Digite help para ver os comandos."
echo "Ctrl+C encerra o console, o servidor e o túnel."
echo "=============================================="
echo

python tools/admin_console.py --base-url http://127.0.0.1:3000 --password-file data/admin-password.txt --log-file logs/antetegemon.log
