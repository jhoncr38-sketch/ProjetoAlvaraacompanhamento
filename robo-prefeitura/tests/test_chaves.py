"""Chave das senhas em vários computadores: um robô entrega a cópia trancada, o outro abre, confere e trabalha."""

from __future__ import annotations

import logging

import pytest

from robo.api import ApiError
from robo.chaves import KeyKeeper
from robo.crypto import SealError, generate_keypair, open_key, open_secret, same_key, seal_for_tests, seal_key
from robo.vault import MemoryStore, RobotCredentials, Vault
from robo.worker import run


class FakeServer:
    """Imita as funções do banco para a chave das senhas (robot_hello, pending, give, take, confirm)."""

    def __init__(self, active_jwk: dict, key_id: str = "k1") -> None:
        self.key_id = key_id
        self.key = active_jwk
        self.robots: dict[str, dict] = {}
        self.handoffs: dict[str, dict] = {}
        self.confirmed: list[str] = []

    def add(self, robot_id: str, name: str, jwk: dict, has_key: bool) -> None:
        self.robots[robot_id] = {"name": name, "public_key": jwk, "key_id": self.key_id if has_key else None}

    def api(self, robot_id: str) -> "RobotView":
        return RobotView(self, robot_id)


class RobotView:
    def __init__(self, server: FakeServer, robot_id: str) -> None:
        self.s = server
        self.id = robot_id

    def hello(self) -> dict:
        me = self.s.robots[self.id]
        return {"name": me["name"], "tax_names": [], "key_ready": me["key_id"] == self.s.key_id, "key_id": self.s.key_id, "key": self.s.key}

    def pending_key_handoffs(self) -> list[dict]:
        if self.s.robots[self.id]["key_id"] != self.s.key_id:
            return []
        return [
            {"robot_id": rid, "name": r["name"], "public_key": r["public_key"]}
            for rid, r in self.s.robots.items()
            if rid != self.id and r["key_id"] != self.s.key_id and rid not in self.s.handoffs
        ]

    def give_key(self, robot_id: str, sealed_key: str) -> None:
        self.s.handoffs[robot_id] = {"sealed_key": sealed_key, "from": self.s.robots[self.id]["name"]}

    def take_key(self) -> dict | None:
        h = self.s.handoffs.get(self.id)
        return None if h is None else {"key_id": self.s.key_id, "key": self.s.key, **h}

    def confirm_key(self, key_id: str) -> None:
        assert key_id == self.s.key_id and self.id in self.s.handoffs
        self.s.robots[self.id]["key_id"] = key_id
        del self.s.handoffs[self.id]
        self.s.confirmed.append(self.id)

    def claim(self, kinds=()):
        return None


KEY_A, JWK_A = generate_keypair()  # primeiro computador: a chave própria dele é a chave das senhas
KEY_B, JWK_B = generate_keypair()  # computador novo
SECRET = "senha-ficticia-123"


def test_chave_trancada_so_abre_no_computador_de_destino():
    sealed = seal_key(JWK_B, KEY_A)
    opened = open_key(KEY_B, sealed)
    assert same_key(opened, JWK_A) and not same_key(opened, JWK_B)
    with pytest.raises(SealError):
        open_key(KEY_A, sealed)  # trancada para B: A (ou o banco) não abre
    with pytest.raises(SealError):
        open_key(KEY_B, "bobagem")


def test_cofre_guarda_a_copia_da_chave_e_a_ativacao_descarta(tmp_path):
    vault = Vault(MemoryStore(), tmp_path)
    vault.save("r1", "Robô", "token", KEY_B)
    assert vault.load().secret_key is None and vault.load().password_key is not None
    vault.save_secret_key(KEY_A)
    creds = vault.load()
    assert same_key(creds.secret_key, JWK_A) and same_key(creds.password_key, JWK_A) and same_key(creds.private_key, JWK_B)
    assert b"PRIVATE KEY" not in vault.secret_key_file.read_bytes()  # trancada no disco
    vault.save("r2", "Robô", "token2", KEY_B)  # ativado de novo: chega outra cópia
    assert vault.load().secret_key is None and not vault.secret_key_file.exists()


def test_um_computador_entrega_a_chave_e_o_outro_passa_a_abrir_as_senhas(caplog):
    server = FakeServer(JWK_A)
    server.add("a", "Robô do escritório (Alex)", JWK_A, has_key=True)
    server.add("b", "Robô do escritório (OUTRO-PC)", JWK_B, has_key=False)
    creds_a = RobotCredentials("a", "A", "ta", KEY_A)
    creds_b = RobotCredentials("b", "B", "tb", KEY_B)
    saved: list = []
    keeper_a = KeyKeeper(server.api("a"), creds_a)
    keeper_b = KeyKeeper(server.api("b"), creds_b, saved.append)

    with caplog.at_level(logging.INFO, logger="robo"):
        assert keeper_b.sync(server.api("b").hello()) is False  # ainda sem a chave
        assert keeper_b.sync(server.api("b").hello()) is False
        assert caplog.text.count("Aguardando a chave das senhas") == 1  # avisa uma vez só
        assert keeper_a.sync(server.api("a").hello()) is True  # A tem a chave e entrega para B
        assert "Entreguei a chave das senhas para 'Robô do escritório (OUTRO-PC)'" in caplog.text
        assert keeper_b.sync(server.api("b").hello()) is True
        assert "Recebi a chave das senhas de 'Robô do escritório (Alex)'" in caplog.text
    assert server.confirmed == ["b"] and len(saved) == 1 and same_key(saved[0], JWK_A)
    # Senha trancada no site com a chave das senhas abre no computador novo.
    assert open_secret(creds_b.password_key, seal_for_tests(JWK_A, SECRET)) == SECRET
    assert server.api("a").pending_key_handoffs() == []  # ninguém mais esperando


def test_copia_que_nao_confere_nao_e_aceita():
    server = FakeServer(JWK_A)
    server.add("b", "B", JWK_B, has_key=False)
    other, _ = generate_keypair()
    server.handoffs["b"] = {"sealed_key": seal_key(JWK_B, other), "from": "Intruso"}  # chave errada, trancada certinho
    creds_b = RobotCredentials("b", "B", "tb", KEY_B)
    assert KeyKeeper(server.api("b"), creds_b).sync(server.api("b").hello()) is False
    assert creds_b.secret_key is None and server.confirmed == []


def test_chave_recomecada_neste_computador_descarta_a_copia_antiga():
    server = FakeServer(JWK_B)  # a chave das senhas agora é a própria de B
    server.add("b", "B", JWK_B, has_key=True)
    creds_b = RobotCredentials("b", "B", "tb", KEY_B, secret_key=KEY_A)  # cópia antiga guardada
    saved: list = []
    assert KeyKeeper(server.api("b"), creds_b, saved.append).sync(server.api("b").hello()) is True
    assert creds_b.secret_key is None and saved == [None] and same_key(creds_b.password_key, JWK_B)


def test_banco_antigo_sem_chave_das_senhas_continua_como_antes():
    class OldApi:
        def pending_key_handoffs(self):
            raise AssertionError("não devia chamar")

    creds = RobotCredentials("a", "A", "ta", KEY_A)
    assert KeyKeeper(OldApi(), creds).sync({"name": "A", "tax_names": []}) is True


def test_robo_desativado_no_meio_da_entrega_para_tudo():
    class Revoked(RobotView):
        def pending_key_handoffs(self):
            raise ApiError("Robô não autorizado", "28000")

    server = FakeServer(JWK_A)
    server.add("a", "A", JWK_A, has_key=True)
    view = Revoked(server, "a")
    with pytest.raises(ApiError):
        KeyKeeper(view, RobotCredentials("a", "A", "ta", KEY_A)).sync(view.hello())


def test_laco_fica_laranja_esperando_a_chave_e_verde_quando_ela_chega():
    server = FakeServer(JWK_A)
    server.add("a", "A", JWK_A, has_key=True)
    server.add("b", "B", JWK_B, has_key=False)
    statuses: list[str] = []
    turns = {"n": 0}

    def sleep(_s):
        turns["n"] += 1
        if turns["n"] == 1:  # enquanto B espera, A liga e entrega a chave
            KeyKeeper(server.api("a"), RobotCredentials("a", "A", "ta", KEY_A)).sync(server.api("a").hello())

    run(
        server.api("b"),
        RobotCredentials("b", "B", "tb", KEY_B),
        search=lambda **_: None,
        poll_seconds=0,
        stop=lambda: turns["n"] >= 3,
        status=statuses.append,
        sleep=sleep,
    )
    assert statuses[0] == "aguardando_chave"
    assert "esperando" in statuses and statuses.index("esperando") > 0
    assert server.robots["b"]["key_id"] == "k1"
