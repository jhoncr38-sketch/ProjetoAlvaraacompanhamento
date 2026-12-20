"""Robô em segundo plano: liga, se recupera, espera ativação, desliga e se atualiza (sem navegador nem ícone)."""

from __future__ import annotations

import sys
import threading
from pathlib import Path

import pytest

from robo import atualizar
from robo.api import ApiError
from robo.config import get_settings
from robo.servico import Service, backoff
from robo.vault import VaultError


def settings():
    return get_settings({"ALVARA_SUPABASE_URL": "https://abc.supabase.co", "ALVARA_SUPABASE_ANON_KEY": "sb_publishable_x"})


class FakeVault:
    def __init__(self, state):
        self.state = state
        self.info_file = state["info_file"]

    def load(self):
        if not self.state["activated"]:
            raise VaultError("não ativado")
        return "credenciais"


def make(tmp_path: Path, run_worker, *, activated=True, **kw):
    info = tmp_path / "robo.json"
    info.write_text("{}", encoding="utf-8")
    state = {"activated": activated, "info_file": info}
    service = Service(
        settings(),
        run_worker=run_worker,
        vault_factory=lambda: FakeVault(state),
        stop_flag=tmp_path / "parar.flag",
        show_flag=tmp_path / "mostrar-navegador.flag",
        tick=0.01,
        **kw,
    )
    service.sleep = lambda seconds, _orig=service.sleep: _orig(min(seconds, 0.02))
    return service, state


def run_in_thread(service):
    t = threading.Thread(target=service.worker_loop, daemon=True)
    t.start()
    return t


def test_liga_de_novo_depois_de_erro_e_desliga_a_pedido(tmp_path):
    calls = []

    def worker(service, creds):
        calls.append(creds)
        if len(calls) < 3:
            raise RuntimeError("navegador caiu")
        service.set_status("esperando")
        while not service.should_stop():
            service.sleep(1)
        return 0

    service, _ = make(tmp_path, worker)
    t = run_in_thread(service)
    for _ in range(300):
        if service.status == "esperando":
            break
        threading.Event().wait(0.01)
    assert len(calls) == 3 and service.status == "esperando"
    service.request_stop()
    t.join(2)
    assert not t.is_alive()
    assert service.finish() is False
    assert service.status == "parado"


def test_espera_ativacao_e_liga_sozinho_depois(tmp_path):
    started = threading.Event()

    def worker(service, creds):
        started.set()
        service.request_stop()
        return 0

    service, state = make(tmp_path, worker, activated=False)
    t = run_in_thread(service)
    for _ in range(100):
        if service.status == "ativar":
            break
        threading.Event().wait(0.01)
    assert service.status == "ativar"
    assert not started.is_set()
    state["activated"] = True
    t.join(2)
    assert started.is_set()


def test_desativado_no_sistema_espera_nova_ativacao(tmp_path):
    calls = []

    def worker(service, creds):
        calls.append(1)
        if len(calls) == 1:
            return 2  # o sistema recusou o token
        service.request_stop()
        return 0

    service, state = make(tmp_path, worker)
    t = run_in_thread(service)
    for _ in range(100):
        if service.status == "desativado":
            break
        threading.Event().wait(0.01)
    assert service.status == "desativado" and len(calls) == 1
    import os

    os.utime(state["info_file"], (1, 1))  # alguém ativou de novo (robo.json regravado)
    t.join(2)
    assert len(calls) == 2


def test_sem_conexao_tenta_de_novo(tmp_path):
    calls = []

    def worker(service, creds):
        calls.append(1)
        if len(calls) == 1:
            raise ApiError("sem internet")
        service.request_stop()
        return 0

    service, _ = make(tmp_path, worker)
    seen = []
    service.listeners.append(lambda: seen.append(service.status))
    t = run_in_thread(service)
    t.join(2)
    assert "sem_conexao" in seen and len(calls) == 2


def test_arquivo_parar_desliga_depois_da_tarefa(tmp_path):
    def worker(service, creds):
        (tmp_path / "parar.flag").write_text("parar")
        assert service.should_stop()
        return 0

    service, _ = make(tmp_path, worker)
    t = run_in_thread(service)
    t.join(2)
    assert not t.is_alive()
    assert service.finish() is False  # o instalador pediu: não chama atualização


def test_versao_nova_baixada_para_o_robo_e_chama_o_instalador(tmp_path):
    installer = tmp_path / "Instalar-Robo-Prefeitura-9.9.9.exe"
    launched, attempts = [], []
    rel = atualizar.Release("9.9.9", "https://github.com/x/y/releases/download/robo-v9.9.9/a.exe", "0" * 64, 10)

    def worker(service, creds):
        service.set_status("esperando")
        while not service.should_stop():
            service.sleep(1)
        return 0

    service, _ = make(
        tmp_path,
        worker,
        find_update=lambda s: rel,
        download=lambda r: installer,
        launch_installer=launched.append,
        recently_tried=lambda v: False,
        remember_attempt=attempts.append,
    )
    t = run_in_thread(service)
    message = service.check_update()
    assert "9.9.9" in message
    t.join(2)
    assert not t.is_alive()
    assert service.finish() is True
    assert launched == [installer] and attempts == ["9.9.9"]
    assert service.status == "atualizando"


def test_desligar_com_versao_baixada_nao_instala(tmp_path):
    launched = []
    service, _ = make(tmp_path, lambda s, c: 0, launch_installer=launched.append, remember_attempt=lambda v: None)
    service.pending_installer = tmp_path / "x.exe"
    service.pending_version = "9.9.9"
    service.request_stop()
    assert service.finish() is False and launched == []


def test_procurar_atualizacao_mensagens(tmp_path):
    service, _ = make(tmp_path, lambda s, c: 0, find_update=lambda s: None)
    assert "versão mais nova" in service.check_update(manual=True)

    def falha(_s):
        raise atualizar.UpdateError("Não consegui procurar atualização (GitHub respondeu 403).")

    service, _ = make(tmp_path, lambda s, c: 0, find_update=falha)
    assert "403" in service.check_update(manual=True)

    rel = atualizar.Release("9.9.9", "u", "0" * 64, 10)
    service, _ = make(tmp_path, lambda s, c: 0, find_update=lambda s: rel, recently_tried=lambda v: True)
    assert "tento de novo mais tarde" in service.check_update(manual=False)
    assert service.pending_installer is None


def test_mostrar_navegador_liga_e_desliga(tmp_path):
    service, _ = make(tmp_path, lambda s, c: 0)
    assert not service.visible()
    service.set_visible(True)
    assert service.visible()
    service.set_visible(False)
    assert not service.visible()


def test_espera_crescente_ate_5_minutos():
    assert [backoff(n) for n in (1, 2, 4, 30)] == [15, 30, 60, 300]


@pytest.mark.skipif(sys.platform != "win32", reason="trava do Windows")
def test_um_robo_por_vez():
    from robo.instancia import acquire

    name = "Local\\AlvaraRoboPrefeituraTeste"
    first = acquire(name)
    assert first is not None
    assert acquire(name) is None
    first.release()
    again = acquire(name)
    assert again is not None
    again.release()
