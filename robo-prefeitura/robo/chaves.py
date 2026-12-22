"""Chave das senhas em vários computadores.

O site tranca cada senha da Prefeitura com a "chave das senhas" do escritório. Cada computador com o robô
guarda uma cópia dela:

- Computador que já tem a chave: entrega uma cópia trancada para cada computador novo que estiver esperando.
- Computador novo: espera a cópia chegar, abre com a chave própria, confere que é a chave certa e avisa o sistema.
  Até lá ele não pega tarefa (o sistema não entrega) e o ícone fica laranja.

O banco só repassa a cópia trancada: não consegue abrir.
"""

from __future__ import annotations

import logging
from typing import Callable

from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

from .api import ApiError, RobotApi
from .crypto import SealError, open_key, same_key, seal_key
from .vault import RobotCredentials

log = logging.getLogger("robo")

SaveKey = Callable[[RSAPrivateKey | None], None]


class KeyKeeper:
    def __init__(self, api: RobotApi, creds: RobotCredentials, save_key: SaveKey = lambda _k: None) -> None:
        self.api = api
        self.creds = creds
        self.save_key = save_key
        self._said_waiting = False
        self._said_mismatch = False
        self._no_handoffs = False

    def sync(self, hello: dict) -> bool:
        """Confere a chave das senhas com o que o sistema disse em "estou ligado".

        Devolve True se este computador pode abrir as senhas (e trabalhar). Banco antigo, sem chave das senhas
        (sem "key_ready"): a chave própria vale, como antes."""
        if "key_ready" not in hello:
            return True
        if hello.get("key_ready"):
            self._said_waiting = False
            ok = self._align(hello.get("key"))
            self._give_to_waiting()
            return ok
        return self._take()

    def _align(self, jwk: dict | None) -> bool:
        """Usa a chave que confere com a chave das senhas do sistema (a cópia recebida ou a própria)."""
        if jwk is None:
            return True
        if same_key(self.creds.secret_key, jwk):
            return True
        if same_key(self.creds.private_key, jwk):
            if self.creds.secret_key is not None:
                # A chave foi recomeçada neste computador: a cópia antiga não serve mais.
                self.creds.secret_key = None
                self.save_key(None)
            return True
        if not self._said_mismatch:
            log.error("A chave das senhas deste computador não confere com a do sistema. Ative este computador de novo.")
            self._said_mismatch = True
        return False

    def _give_to_waiting(self) -> None:
        if self._no_handoffs:
            return
        try:
            waiting = self.api.pending_key_handoffs()
        except ApiError as exc:
            if exc.unauthorized:
                raise
            if exc.code == "PGRST202":  # banco ainda sem a entrega de chave
                self._no_handoffs = True
                return
            log.warning("Não consegui ver se algum computador espera a chave das senhas (%s).", exc)
            return
        for other in waiting:
            try:
                self.api.give_key(other["robot_id"], seal_key(other["public_key"], self.creds.password_key))
                log.info("Entreguei a chave das senhas para '%s'.", other.get("name"))
            except ApiError as exc:
                if exc.unauthorized:
                    raise
                log.warning("Não consegui entregar a chave das senhas para '%s' (%s).", other.get("name"), exc)
            except SealError as exc:
                log.warning("Chave pública de '%s' inválida (%s).", other.get("name"), exc)

    def _take(self) -> bool:
        try:
            data = self.api.take_key()
        except ApiError as exc:
            if exc.unauthorized:
                raise
            log.warning("Não consegui buscar a chave das senhas (%s).", exc)
            return False
        if not data:
            if not self._said_waiting:
                log.info(
                    "Aguardando a chave das senhas: deixe ligado um computador que já tenha o robô; "
                    "ele entrega a chave sozinho."
                )
                self._said_waiting = True
            return False
        try:
            key = open_key(self.creds.private_key, data["sealed_key"])
        except SealError as exc:
            log.warning("%s Vou esperar outra cópia.", exc)
            return False
        if not same_key(key, data.get("key")):
            log.warning("A chave das senhas que chegou não confere com a do sistema. Vou esperar outra cópia.")
            return False
        self.save_key(key)
        self.creds.secret_key = key
        self.api.confirm_key(data["key_id"])
        self._said_waiting = False
        log.info("Recebi a chave das senhas de '%s'. Este computador já pode trabalhar.", data.get("from") or "outro computador")
        return True
