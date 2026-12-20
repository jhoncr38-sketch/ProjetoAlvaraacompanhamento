"""Uso (a partir da pasta robo-prefeitura):

    .venv\\Scripts\\python.exe -m robo ativar [CÓDIGO]   ativa este computador com o código das Configurações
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
from .config import ConfigError, get_settings
from .crypto import generate_keypair, new_token, token_hash
from .logs import setup
from .vault import Vault, VaultError


def cmd_activate(code: str | None) -> int:
    settings = get_settings()
    vault = Vault()
    code = (code or input("Código de ativação (ex.: ABCD-EFGH): ")).strip()
    name = f"Robô do escritório ({socket.gethostname()})"
    private_key, jwk = generate_keypair()
    token = new_token()
    try:
        result = RobotApi(settings).activate(code, name, jwk, token_hash(token))
    except ApiError as exc:
        print(f"\nNão deu certo: {exc}")
        return 1
    vault.save(result["robot_id"], result["name"], token, private_key)
    print(f"\nPronto! Este computador foi ativado como '{result['name']}'.")
    print("Agora configure a senha da Prefeitura nas empresas (no sistema, aba Taxas de cada empresa)")
    print("e deixe o robô ligado com 'iniciar-robo'.")
    return 0


def cmd_run(visible: bool, once: bool) -> int:
    from playwright.sync_api import sync_playwright

    from . import guide, portal, statement, worker

    log = setup()
    settings = get_settings()
    try:
        creds = Vault().load()
    except VaultError as exc:
        log.error(str(exc))
        return 1
    api = RobotApi(settings, creds.token)
    with sync_playwright() as pw:

        def search(job, secret, report):
            return portal.run_search(pw, settings, job, secret, report, visible=visible)

        def make_guide(job, secret, report):
            return guide.run_guide(pw, settings, job, secret, report, visible=visible)

        def make_statement(job, secret, report):
            return statement.run_statement(pw, settings, job, secret, report, visible=visible)

        try:
            return worker.run(api, creds, search, settings.poll_seconds, once=once, guide=make_guide, statement=make_statement)
        except KeyboardInterrupt:
            log.info("Robô desligado.")
            return 0
        except ApiError as exc:
            log.error("Não consegui falar com o sistema: %s", exc)
            return 1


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
        return 0
    except ApiError as exc:
        print(f"Ativado neste computador, mas o sistema recusou: {exc}")
        return 1


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="robo", description=f"Robô da Prefeitura de Teresina (v{__version__})")
    sub = parser.add_subparsers(dest="cmd", required=True)
    a = sub.add_parser("ativar")
    a.add_argument("codigo", nargs="?")
    r = sub.add_parser("rodar")
    r.add_argument("--ver", action="store_true", help="mostra o navegador (para acompanhar)")
    r.add_argument("--uma-vez", action="store_true", help="processa a fila e termina")
    sub.add_parser("calibrar")
    sub.add_parser("status")
    args = parser.parse_args(argv)
    try:
        if args.cmd == "ativar":
            return cmd_activate(args.codigo)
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
