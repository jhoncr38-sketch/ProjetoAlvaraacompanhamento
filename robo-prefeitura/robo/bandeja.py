"""Ícone do robô ao lado do relógio (bandeja do Windows) e o menu do botão direito.

O ícone e o robô são o mesmo programa: com o ícone lá, o robô está ligado. "Desligar o robô" espera a tarefa
atual terminar. Duplo clique abre o sistema.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
import threading
import webbrowser

import pystray

from . import __version__
from .config import LOG_FILE, ROOT
from .icones import for_status
from .servico import Service

log = logging.getLogger("robo")

CALIBRATE_BAT = ROOT / "calibrar-robo.bat"


class Tray:
    def __init__(self, service: Service) -> None:
        self.service = service
        self._last_status = ""
        self.icon = pystray.Icon(
            "AlvaraRoboPrefeitura",
            icon=for_status(service.status),
            title=self._title(),
            menu=pystray.Menu(
                pystray.MenuItem(f"Robô da Prefeitura {__version__}", None, enabled=False),
                pystray.MenuItem(lambda _item: self.service.status_text, None, enabled=False),
                pystray.Menu.SEPARATOR,
                pystray.MenuItem("Abrir o sistema", self._open_site, default=True),
                pystray.MenuItem(
                    "Mostrar o navegador nas tarefas",
                    self._toggle_visible,
                    checked=lambda _item: self.service.visible(),
                ),
                pystray.MenuItem("Ativar este computador…", self._activate),
                pystray.MenuItem(
                    "Calibrar (abrir o portal para você entrar)…",
                    self._calibrate,
                    visible=lambda _item: CALIBRATE_BAT.exists(),
                ),
                pystray.MenuItem("Ver o registro do robô", self._open_log),
                pystray.MenuItem("Procurar atualização", self._check_update),
                pystray.Menu.SEPARATOR,
                pystray.MenuItem("Desligar o robô", self._stop),
            ),
        )
        service.listeners.append(self.refresh)
        service.notify = self.notify

    def _title(self) -> str:
        return f"Robô da Prefeitura: {self.service.status_text}"[:127]

    def refresh(self) -> None:
        status = self.service.status
        if status != self._last_status:
            self.icon.icon = for_status(status)
            self._last_status = status
        self.icon.title = self._title()
        try:
            self.icon.update_menu()
        except Exception:  # noqa: BLE001
            pass
        if status == "ativar":
            self.notify("Falta ativar este computador: clique com o botão direito no ícone → Ativar este computador.")
        elif status == "desativado":
            self.notify("Este robô foi desativado no sistema. Para usar de novo: botão direito no ícone → Ativar.")
        elif status == "aguardando_chave":
            self.notify("Esperando a chave das senhas: deixe ligado um computador que já tenha o robô; ela chega sozinha.")

    def notify(self, message: str) -> None:
        try:
            self.icon.notify(message, "Robô da Prefeitura")
        except Exception:  # noqa: BLE001 - aviso é opcional
            log.debug("aviso não mostrado", exc_info=True)

    # --- menu -------------------------------------------------------------------------------------------
    def _open_site(self, _icon=None, _item=None) -> None:
        webbrowser.open(f"{self.service.settings.site_url}/taxas")

    def _toggle_visible(self, _icon=None, _item=None) -> None:
        show = not self.service.visible()
        self.service.set_visible(show)
        self.notify(
            "As próximas tarefas vão abrir o navegador na tela (para acompanhar)."
            if show
            else "As próximas tarefas rodam com o navegador escondido."
        )

    def _activate(self, _icon=None, _item=None) -> None:
        subprocess.Popen([sys.executable, "-m", "robo", "ativar", "--janela"], cwd=str(ROOT))  # noqa: S603

    def _calibrate(self, _icon=None, _item=None) -> None:
        os.startfile(str(CALIBRATE_BAT))  # noqa: S606 - arquivo do próprio robô

    def _open_log(self, _icon=None, _item=None) -> None:
        target = LOG_FILE if LOG_FILE.exists() else LOG_FILE.parent
        target.parent.mkdir(parents=True, exist_ok=True)
        os.startfile(str(target))  # noqa: S606

    def _check_update(self, _icon=None, _item=None) -> None:
        def work() -> None:
            self.notify(self.service.check_update(manual=True))

        threading.Thread(target=work, name="procurar-atualizacao", daemon=True).start()

    def _stop(self, _icon=None, _item=None) -> None:
        busy = self.service.status == "trabalhando"
        self.service.request_stop()
        if busy:
            self.notify("Desligando: o robô termina a tarefa atual e desliga.")

    # --- ciclo ------------------------------------------------------------------------------------------
    def run(self) -> None:
        def setup(icon: pystray.Icon) -> None:
            icon.visible = True
            try:
                self.service.worker_loop()
                self.service.finish()
            finally:
                icon.stop()

        self.icon.run(setup=setup)
