"""O robô ligado em segundo plano, com o ícone ao lado do relógio.

    .venv\\Scripts\\pythonw.exe -m robo servico

- Liga sozinho quando este usuário entra no Windows (atalho na pasta Inicializar, criado pelo instalador).
- Se parar por erro, liga de novo (15 s, 30 s ... até 5 min). Sem internet, espera a conexão voltar.
- Computador ainda não ativado (ou robô desativado no sistema): espera alguém ativar pelo menu do ícone.
- Procura versão nova ao ligar e a cada 30 minutos. Baixa, confere e instala quando não há tarefa em andamento.
- Desliga pelo menu do ícone ou pelo arquivo parar.flag (usado pelo instalador e pelo desinstalador), sempre
  depois de terminar a tarefa atual.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from pathlib import Path

from . import __version__
from . import atualizar
from .api import ApiError, RobotApi
from .config import SHOW_BROWSER_FLAG, STOP_FLAG, Settings
from .vault import RobotCredentials, Vault, VaultError

log = logging.getLogger("robo")

STATUS_TEXT = {
    "iniciando": "Ligando…",
    "esperando": "Ligado: esperando pedidos do sistema",
    "aguardando_chave": "Esperando a chave das senhas de outro computador",
    "trabalhando": "Trabalhando numa tarefa da Prefeitura",
    "sem_conexao": "Sem conexão com o sistema (tentando de novo)",
    "ativar": "Falta ativar este computador",
    "desativado": "Desativado no sistema: ative de novo",
    "erro": "Parou por um erro (tentando de novo)",
    "atualizando": "Instalando a versão nova…",
    "desligando": "Desligando (termina a tarefa atual)…",
    "parado": "Desligado",
}

UPDATE_EVERY_SECONDS = 30 * 60

RunWorker = Callable[["Service", RobotCredentials], int]


def backoff(failures: int) -> float:
    return float(min(300, 15 * max(1, failures)))


class Service:
    def __init__(
        self,
        settings: Settings,
        *,
        run_worker: RunWorker | None = None,
        vault_factory: Callable[[], Vault] = Vault,
        find_update: Callable[[Settings], atualizar.Release | None] = atualizar.find_update,
        download: Callable[[atualizar.Release], Path] = atualizar.download,
        launch_installer: Callable[[Path], None] = atualizar.launch_installer,
        recently_tried: Callable[[str], bool] = atualizar.recently_tried,
        remember_attempt: Callable[[str], None] = atualizar.remember_attempt,
        stop_flag: Path = STOP_FLAG,
        show_flag: Path = SHOW_BROWSER_FLAG,
        tick: float = 1.0,
    ) -> None:
        self.settings = settings
        self.run_worker = run_worker or run_real_worker
        self.vault_factory = vault_factory
        self._find_update = find_update
        self._download = download
        self._launch_installer = launch_installer
        self._recently_tried = recently_tried
        self._remember_attempt = remember_attempt
        self.stop_flag = stop_flag
        self.show_flag = show_flag
        self.tick = tick
        self.status = "iniciando"
        self.detail = ""
        self.pending_installer: Path | None = None
        self.pending_version: str | None = None
        self.stop_event = threading.Event()
        self._interrupt = threading.Event()
        self._check_now = threading.Event()
        self._update_lock = threading.Lock()
        self.listeners: list[Callable[[], None]] = []
        self.notify: Callable[[str], None] = lambda _msg: None

    # --- estado -------------------------------------------------------------------------------------------
    @property
    def status_text(self) -> str:
        return STATUS_TEXT.get(self.status, self.status)

    def set_status(self, status: str, detail: str = "") -> None:
        if self.stop_event.is_set() and status in ("esperando", "trabalhando", "sem_conexao"):
            status = "desligando" if status == "trabalhando" else status
        if status == self.status and detail == self.detail:
            return
        self.status, self.detail = status, detail
        for listener in list(self.listeners):
            try:
                listener()
            except Exception:  # noqa: BLE001 - o ícone nunca derruba o robô
                log.debug("falha ao atualizar o ícone", exc_info=True)

    # --- desligar e esperar -------------------------------------------------------------------------------
    def should_stop(self) -> bool:
        return self.stop_event.is_set() or self.stop_flag.exists() or self.pending_installer is not None

    def request_stop(self) -> None:
        self.stop_event.set()
        self._interrupt.set()
        self._check_now.set()
        if self.status == "trabalhando":
            self.set_status("desligando")

    def sleep(self, seconds: float) -> None:
        """Espera, mas acorda logo se pedirem para desligar (pelo menu, pelo arquivo ou por versão nova)."""
        end = time.monotonic() + seconds
        while not self.should_stop():
            left = end - time.monotonic()
            if left <= 0:
                return
            self._interrupt.wait(min(self.tick, left))

    # --- navegador visível --------------------------------------------------------------------------------
    def visible(self) -> bool:
        return self.show_flag.exists()

    def set_visible(self, value: bool) -> None:
        if value:
            self.show_flag.parent.mkdir(parents=True, exist_ok=True)
            self.show_flag.write_text("1", encoding="utf-8")
        else:
            self.show_flag.unlink(missing_ok=True)

    # --- o robô ------------------------------------------------------------------------------------------
    def worker_loop(self) -> None:
        """Mantém o robô ligado até pedirem para desligar ou até a versão nova estar pronta para instalar."""
        failures = 0
        while not self.should_stop():
            try:
                creds = self.vault_factory().load()
            except VaultError:
                self.set_status("ativar")
                self.sleep(5)
                continue
            try:
                code = self.run_worker(self, creds)
            except ApiError as exc:
                if exc.unauthorized:
                    self._wait_reactivation()
                    continue
                failures += 1
                self.set_status("sem_conexao", str(exc))
                log.warning("Sem conexão com o sistema (%s). Tentando de novo em %ss.", exc, int(backoff(failures)))
                self.sleep(backoff(failures))
                continue
            except Exception as exc:  # noqa: BLE001 - o robô se recupera sozinho
                failures += 1
                log.exception("O robô parou por um erro. Liga de novo em %ss.", int(backoff(failures)))
                self.set_status("erro", f"{exc.__class__.__name__}: {exc}"[:200])
                self.sleep(backoff(failures))
                continue
            if code == 2:
                self._wait_reactivation()
                continue
            failures = 0

    def _activation_stamp(self) -> float | None:
        try:
            return self.vault_factory().info_file.stat().st_mtime
        except OSError:
            return None

    def _wait_reactivation(self) -> None:
        log.warning(
            "Este computador foi desativado no sistema (Configurações → Prefeitura). "
            "Para voltar a usar: botão direito no ícone ao lado do relógio → Ativar este computador."
        )
        self.set_status("desativado")
        before = self._activation_stamp()
        while not self.should_stop():
            self.sleep(10)
            if self._activation_stamp() != before:
                return

    # --- atualização -------------------------------------------------------------------------------------
    def check_update(self, manual: bool = False) -> str:
        """Procura, baixa e confere a versão nova. Devolve a mensagem para mostrar."""
        if not self._update_lock.acquire(blocking=False):
            return "Já estou procurando atualização."
        try:
            if self.pending_version:
                return f"A versão {self.pending_version} já foi baixada: instala assim que terminar a tarefa atual."
            try:
                release = self._find_update(self.settings)
            except atualizar.UpdateError as exc:
                log.info("%s", exc)
                return str(exc)
            if release is None:
                return f"Este robô já está na versão mais nova ({__version__})."
            if not manual and self._recently_tried(release.version):
                return f"A versão {release.version} não instalou há pouco; tento de novo mais tarde."
            log.info("Versão nova encontrada: %s. Baixando…", release.version)
            try:
                path = self._download(release)
            except atualizar.UpdateError as exc:
                log.warning("%s", exc)
                return str(exc)
            self.pending_version = release.version
            self.pending_installer = path
            self._interrupt.set()
            message = f"Versão {release.version} baixada: instala assim que terminar a tarefa atual."
            log.info("%s", message)
            self.notify(message)
            return message
        finally:
            self._update_lock.release()

    def check_update_soon(self) -> None:
        self._check_now.set()

    def update_loop(self) -> None:
        while not self.stop_event.is_set() and self.pending_installer is None:
            try:
                self.check_update()
            except Exception:  # noqa: BLE001 - procurar atualização nunca derruba o robô
                log.exception("Falha ao procurar atualização")
            self._check_now.wait(UPDATE_EVERY_SECONDS)
            self._check_now.clear()

    def finish(self) -> bool:
        """Depois que o robô parou: instala a versão nova (se houver e ninguém pediu para desligar).

        Devolve True se o instalador foi chamado (ele liga o robô de novo no fim)."""
        if self.pending_installer is not None and not self.stop_event.is_set() and not self.stop_flag.exists():
            self.set_status("atualizando")
            log.info("Instalando a versão %s. O robô liga de novo sozinho no fim.", self.pending_version)
            try:
                self._remember_attempt(self.pending_version or "")
                self._launch_installer(self.pending_installer)
                return True
            except OSError:
                log.exception("Não consegui abrir o instalador da versão nova")
        self.set_status("parado")
        log.info("Robô desligado.")
        return False


def run_real_worker(service: Service, creds: RobotCredentials) -> int:  # pragma: no cover - abre o navegador de verdade
    from playwright.sync_api import sync_playwright

    from . import guide, portal, statement, worker

    settings = service.settings
    api = RobotApi(settings, creds.token)
    with sync_playwright() as pw:

        def search(job, secret, report):
            return portal.run_search(pw, settings, job, secret, report, visible=service.visible())

        def make_guide(job, secret, report):
            return guide.run_guide(pw, settings, job, secret, report, visible=service.visible())

        def make_statement(job, secret, report):
            return statement.run_statement(pw, settings, job, secret, report, visible=service.visible())

        return worker.run(
            api,
            creds,
            search,
            settings.poll_seconds,
            stop=service.should_stop,
            guide=make_guide,
            statement=make_statement,
            status=service.set_status,
            sleep=service.sleep,
            save_key=lambda key: service.vault_factory().save_secret_key(key),
        )


def main(settings: Settings) -> int:  # pragma: no cover - ícone e navegador de verdade
    from .instancia import acquire
    from .logs import setup

    setup(verbose=False)
    lock = acquire()
    if lock is None:
        _message("O robô da Prefeitura já está ligado neste computador.\n\nProcure o ícone ao lado do relógio.")
        return 0
    STOP_FLAG.unlink(missing_ok=True)  # sinal antigo (o instalador desligou a versão anterior)
    service = Service(settings)
    log.info("Robô da Prefeitura %s ligando em segundo plano.", __version__)
    threading.Thread(target=service.update_loop, name="atualizacao", daemon=True).start()
    try:
        try:
            from .bandeja import Tray

            tray = Tray(service)
        except Exception:  # noqa: BLE001 - sem ícone, o robô trabalha mesmo assim
            log.exception("Não consegui mostrar o ícone ao lado do relógio; o robô segue sem ele.")
            service.worker_loop()
            service.finish()
            return 0
        tray.run()
        return 0
    finally:
        lock.release()


def _message(text: str) -> None:  # pragma: no cover - janela do Windows
    try:
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, text, "Robô da Prefeitura", 0x40)
    except Exception:  # noqa: BLE001
        pass
