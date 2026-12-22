"""Uso (a partir da pasta robo-prefeitura):

    .venv\\Scripts\\python.exe -m robo ativar [CÓDIGO]   ativa este computador com o código das Configurações
    .venv\\Scripts\\pythonw.exe -m robo ativar --janela  o mesmo, numa janelinha (menu do ícone e menu Iniciar)
    .venv\\Scripts\\pythonw.exe -m robo servico         robô em segundo plano com o ícone ao lado do relógio (instalado)
    .venv\\Scripts\\python.exe -m robo rodar [--ver]     fica esperando buscas (com --ver, mostra o navegador)
    .venv\\Scripts\\python.exe -m robo calibrar          abre o portal para você entrar e guarda o "esqueleto" das telas
    .venv\\Scripts\\python.exe -m robo status            mostra se este computador está ativado
"""

from __future__ import annotations

import argparse
import socket
import sys

from . import __version__
from .api import ApiError, RobotApi
from .config import STOP_FLAG, ConfigError, Settings, get_settings
from .crypto import generate_keypair, new_token, token_hash
from .logs import setup
from .vault import Vault, VaultError


def activate(settings: Settings, code: str, vault: Vault | None = None) -> tuple[bool, str]:
    """Troca o código das Configurações pelo acesso deste computador. Devolve (deu certo, nome do robô ou motivo)."""
    vault = vault or Vault()
    code = (code or "").strip()
    if not code:
        return False, "Digite o código de ativação."
    name = f"Robô do escritório ({socket.gethostname()})"
    private_key, jwk = generate_keypair()
    token = new_token()
    try:
        result = RobotApi(settings).activate(code, name, jwk, token_hash(token))
    except ApiError as exc:
        return False, str(exc)
    vault.save(result["robot_id"], result["name"], token, private_key)
    return True, result["name"]


def cmd_activate(code: str | None) -> int:
    settings = get_settings()
    code = code or input("Código de ativação (ex.: ABCD-EFGH): ")
    ok, message = activate(settings, code)
    if not ok:
        print(f"\nNão deu certo: {message}")
        return 1
    print(f"\nPronto! Este computador foi ativado como '{message}'.")
    print("Se outro computador do escritório já tem o robô, as senhas da Prefeitura chegam sozinhas quando ele estiver ligado.")
    print("Se este é o primeiro, configure a senha da Prefeitura nas empresas (no sistema, aba Taxas de cada empresa).")
    return 0


def cmd_activate_window() -> int:  # pragma: no cover - janela de verdade
    import tkinter as tk
    from tkinter import messagebox, simpledialog

    title = "Ativar o robô da Prefeitura"
    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        settings = get_settings()
        if Vault().is_activated() and not messagebox.askyesno(
            title,
            "Este computador já está ativado.\n\nAtivar de novo cria um acesso novo para este computador. As senhas "
            "da Prefeitura continuam guardadas: chegam de novo de outro computador com o robô.\n\n"
            "Ativar de novo mesmo assim?",
            icon="warning",
            parent=root,
        ):
            return 0
        code = simpledialog.askstring(
            title,
            "No sistema: Configurações → Prefeitura (taxas) → Ativar o robô.\n\nDigite o código mostrado (ex.: ABCD-EFGH):",
            parent=root,
        )
        if not code or not code.strip():
            return 1
        ok, message = activate(settings, code)
        if ok:
            messagebox.showinfo(
                title,
                f"Pronto! Este computador foi ativado como '{message}'.\n\n"
                "O robô começa a trabalhar sozinho em alguns segundos. Se outro computador do escritório já tem o "
                "robô, as senhas da Prefeitura chegam sozinhas quando ele estiver ligado.",
                parent=root,
            )
            return 0
        messagebox.showerror(title, f"Não deu certo: {message}\n\nGere um código novo no sistema e tente de novo.", parent=root)
        return 1
    except ConfigError as exc:
        messagebox.showerror(title, f"Configuração: {exc}", parent=root)
        return 1
    finally:
        root.destroy()


def cmd_run(visible: bool, once: bool) -> int:
    from playwright.sync_api import sync_playwright

    from . import guide, portal, statement, worker
    from .instancia import acquire

    log = setup()
    settings = get_settings()
    try:
        creds = Vault().load()
    except VaultError as exc:
        log.error(str(exc))
        return 1
    lock = acquire()
    if lock is None:
        log.error("O robô já está ligado neste computador (ícone ao lado do relógio ou outra janela). Desligue-o antes.")
        return 1
    STOP_FLAG.unlink(missing_ok=True)
    api = RobotApi(settings, creds.token)
    with sync_playwright() as pw:

        def search(job, secret, report):
            return portal.run_search(pw, settings, job, secret, report, visible=visible)

        def make_guide(job, secret, report):
            return guide.run_guide(pw, settings, job, secret, report, visible=visible)

        def make_statement(job, secret, report):
            return statement.run_statement(pw, settings, job, secret, report, visible=visible)

        try:
            return worker.run(
                api,
                creds,
                search,
                settings.poll_seconds,
                once=once,
                stop=STOP_FLAG.exists,
                guide=make_guide,
                statement=make_statement,
                save_key=Vault().save_secret_key,
            )
        except KeyboardInterrupt:
            log.info("Robô desligado.")
            return 0
        except ApiError as exc:
            log.error("Não consegui falar com o sistema: %s", exc)
            return 1
        finally:
            lock.release()


def cmd_status() -> int:
    settings = get_settings()
    try:
        creds = Vault().load()
    except VaultError as exc:
        print(exc)
        return 1
    try:
        hello = RobotApi(settings, creds.token).hello()
        print(f"Ativado como '{hello['name']}'. Tributos aceitos: {', '.join(hello.get('tax_names') or [])}")
        if hello.get("key_ready") is False:
            print("Ainda esperando a chave das senhas: deixe ligado um computador que já tenha o robô.")
        return 0
    except ApiError as exc:
        print(f"Ativado neste computador, mas o sistema recusou: {exc}")
        return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="robo", description=f"Robô da Prefeitura de Teresina (v{__version__})")
    sub = parser.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("ativar")
    a.add_argument("codigo", nargs="?")
    a.add_argument("--janela", action="store_true", help="pede o código numa janelinha")
    sub.add_parser("servico", help="robô em segundo plano com o ícone ao lado do relógio")
    sub.add_parser("versao")
    r = sub.add_parser("rodar")
    r.add_argument("--ver", action="store_true", help="mostra o navegador (para acompanhar)")
    r.add_argument("--uma-vez", action="store_true", help="processa a fila e termina")
    sub.add_parser("calibrar")
    sub.add_parser("status")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "ativar":
            return cmd_activate_window() if args.janela else cmd_activate(args.codigo)
        if args.cmd == "servico":
            from .servico import main as service_main

            return service_main(get_settings())
        if args.cmd == "versao":
            print(__version__)
            return 0
        if args.cmd == "rodar":
            return cmd_run(args.ver, args.uma_vez)
        if args.cmd == "calibrar":
            from .calibrate import run

            return run(get_settings())
        return cmd_status()
    except ConfigError as exc:
        print(f"Configuração: {exc}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
