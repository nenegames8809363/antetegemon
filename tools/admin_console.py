#!/usr/bin/env python3
"""Console local de administração do Antetegemon. Usa somente a biblioteca padrão."""
import argparse
import json
import os
import shlex
import sys
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path


def request(base_url, password, endpoint, method="GET", payload=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"X-Admin-Password": password, "Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(base_url.rstrip("/") + endpoint, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=8) as response:
            raw = response.read().decode("utf-8", errors="replace")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as error:
        try:
            detail = json.loads(error.read().decode("utf-8", errors="replace")).get("error", str(error))
        except Exception:
            detail = str(error)
        raise RuntimeError(detail) from error
    except (urllib.error.URLError, TimeoutError) as error:
        raise RuntimeError(f"Servidor local indisponível: {error}") from error


def print_help():
    print("""
Comandos disponíveis:
  help                         Mostra esta ajuda
  stats                        Estatísticas do servidor
  users                        Lista contas e seus IDs
  chats                        Lista conversas e seus IDs
  messages <id-da-conversa>    Lista IDs das mensagens de uma conversa
  ban <usuario> [motivo]       Suspende uma conta
  unban <usuario>              Remove o banimento
  deluser <usuario>            Exclui a conta e mensagens/arquivos associados
  delmsg <id-da-mensagem>      Apaga uma mensagem
  clearchat <id-da-conversa>   Apaga todas as mensagens da conversa
  delchat <id-da-conversa>     Exclui a conversa e seu histórico
  logs [quantidade]            Mostra os últimos eventos registrados
  exit                         Fecha o console e encerra servidor + túnel

Os logs registram eventos e metadados, nunca senhas nem o texto privado das mensagens.
O painel web fica no endereço público terminado em /admin.
""".strip())


def pretty_time(timestamp):
    if not timestamp:
        return "-"
    return time.strftime("%d/%m/%Y %H:%M", time.localtime(timestamp / 1000))


def run_command(parts, base_url, password):
    if not parts:
        return True
    command = parts[0].lower()
    try:
        if command in ("help", "h", "?"):
            print_help()
        elif command == "stats":
            stats = request(base_url, password, "/api/admin/stats")["stats"]
            for key, value in stats.items():
                print(f"  {key}: {value}")
        elif command == "users":
            users = request(base_url, password, "/api/admin/users")["users"]
            if not users:
                print("Nenhuma conta cadastrada.")
            for user in users:
                state = "BANIDA" if user.get("banned") else "ativa"
                print(f"{user['username']:<22} {state:<7} id={user['id']} criada={pretty_time(user.get('createdAt'))}")
        elif command == "chats":
            chats = request(base_url, password, "/api/admin/chats")["chats"]
            if not chats:
                print("Nenhuma conversa cadastrada.")
            for chat in chats:
                people = ", ".join(chat.get("members", []))
                print(f"{chat['id']} | {chat['title']} | {chat['type']} | {chat['messageCount']} mensagens | {people}")
        elif command == "messages":
            if len(parts) != 2:
                print("Uso: messages <id-da-conversa>")
                return True
            messages = request(base_url, password, f"/api/admin/chats/{parts[1]}/messages")["messages"]
            if not messages:
                print("Esta conversa não tem mensagens.")
            for message in messages:
                preview = message.get("preview", "").replace("\n", " ")[:90]
                print(f"{message['id']} | {pretty_time(message.get('createdAt'))} | @{message.get('sender', '?')} | {message.get('type', 'text')} | {preview}")
        elif command in ("ban", "unban", "deluser"):
            if len(parts) < 2:
                print(f"Uso: {command} <usuario> [motivo]")
                return True
            username = parts[1].lstrip("@").lower()
            users = request(base_url, password, "/api/admin/users")["users"]
            user = next((item for item in users if item["username"].lower() == username), None)
            if not user:
                raise RuntimeError("Usuário não encontrado. Use 'users' para listar.")
            if command == "ban":
                reason = " ".join(parts[2:]).strip() or "Banido pela administração"
                request(base_url, password, f"/api/admin/users/{user['id']}/ban", "POST", {"reason": reason})
                print(f"Conta @{username} banida.")
            elif command == "unban":
                request(base_url, password, f"/api/admin/users/{user['id']}/unban", "POST", {})
                print(f"Conta @{username} desbanida.")
            else:
                answer = input(f"Excluir @{username} e suas mensagens/arquivos? Digite SIM para confirmar: ")
                if answer == "SIM":
                    request(base_url, password, f"/api/admin/users/{user['id']}", "DELETE")
                    print(f"Conta @{username} excluída.")
                else:
                    print("Cancelado.")
        elif command in ("delmsg", "delete-message"):
            if len(parts) != 2:
                print("Uso: delmsg <id-da-mensagem>")
                return True
            request(base_url, password, f"/api/admin/messages/{parts[1]}", "DELETE")
            print("Mensagem removida.")
        elif command in ("clearchat", "clear-chat"):
            if len(parts) != 2:
                print("Uso: clearchat <id-da-conversa>")
                return True
            result = request(base_url, password, f"/api/admin/chats/{parts[1]}/messages", "DELETE")
            print(f"{result.get('deleted', 0)} mensagens removidas.")
        elif command in ("delchat", "delete-chat"):
            if len(parts) != 2:
                print("Uso: delchat <id-da-conversa>")
                return True
            answer = input("Excluir esta conversa e todo o histórico? Digite SIM para confirmar: ")
            if answer == "SIM":
                request(base_url, password, f"/api/admin/chats/{parts[1]}", "DELETE")
                print("Conversa excluída.")
            else:
                print("Cancelado.")
        elif command == "logs":
            amount = 80
            if len(parts) > 1:
                amount = max(1, min(300, int(parts[1])))
            lines = request(base_url, password, f"/api/admin/logs?limit={amount}")["lines"]
            for line in lines:
                try:
                    event = json.loads(line)
                    extras = " ".join(f"{key}={value}" for key, value in event.items() if key not in ("time", "level", "event"))
                    print(f"{event.get('time', '')} {event.get('level', ''):5} {event.get('event', '')} {extras}")
                except Exception:
                    print(line)
        elif command in ("exit", "quit", "q"):
            return False
        else:
            print("Comando desconhecido. Digite 'help'.")
    except (RuntimeError, ValueError, KeyError) as error:
        print(f"ERRO: {error}")
    return True


def follow_log(log_path, stop_event):
    path = Path(log_path)
    position = 0
    try:
        if path.exists():
            with path.open("r", encoding="utf-8", errors="replace") as handle:
                chunk = handle.read()
                position = handle.tell()
            lines = chunk.splitlines()
            print("\n--- Eventos recentes ---")
            for line in lines[-12:]:
                print("[LOG] " + line.rstrip())
            print("--- acompanhando novos eventos ---\n")
    except OSError:
        pass
    while not stop_event.is_set():
        try:
            if path.exists():
                size = path.stat().st_size
                if size < position:
                    position = 0
                with path.open("r", encoding="utf-8", errors="replace") as handle:
                    handle.seek(position)
                    chunk = handle.read()
                    position = handle.tell()
                for line in chunk.splitlines():
                    if line:
                        print("\n[LOG] " + line.rstrip())
        except OSError:
            pass
        stop_event.wait(0.5)


def main():
    parser = argparse.ArgumentParser(description="Console de administração do Antetegemon")
    parser.add_argument("--base-url", default="http://127.0.0.1:3000")
    parser.add_argument("--password-file", default="data/admin-password.txt")
    parser.add_argument("--log-file", default="logs/antetegemon.log")
    args = parser.parse_args()
    password_path = Path(args.password_file)
    if not password_path.is_file():
        print(f"Arquivo de senha não encontrado: {password_path}", file=sys.stderr)
        return 2
    password = password_path.read_text(encoding="utf-8").strip()
    if len(password) < 24:
        print("A senha administrativa está inválida. Verifique data/admin-password.txt.", file=sys.stderr)
        return 2
    try:
        request(args.base_url, password, "/api/admin/stats")
    except RuntimeError as error:
        print(f"Não consegui autenticar no servidor: {error}", file=sys.stderr)
        return 2

    print("\nANTETEGEMON · CONSOLE PYTHON")
    print(f"Servidor local: {args.base_url}")
    print("O log aparece abaixo em tempo real. Digite 'help' para os comandos.\n")
    print_help()
    stop_event = threading.Event()
    watcher = threading.Thread(target=follow_log, args=(args.log_file, stop_event), daemon=True)
    watcher.start()
    try:
        while True:
            try:
                raw = input("\nante> ")
            except EOFError:
                break
            try:
                parts = shlex.split(raw)
            except ValueError as error:
                print(f"Comando inválido: {error}")
                continue
            if not run_command(parts, args.base_url, password):
                break
    except KeyboardInterrupt:
        print("\nEncerrando console...")
    finally:
        stop_event.set()
        watcher.join(timeout=1)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
