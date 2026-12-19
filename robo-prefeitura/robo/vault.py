"""Cofre do robô.

- No cofre do Windows (Gerenciador de Credenciais): o token do robô e a chave que tranca o arquivo da chave privada.
- Em %LOCALAPPDATA%\\AlvaraRoboPrefeitura: a chave privada RSA trancada (Fernet) e dados públicos do robô.
Nada disso vai para o repositório, para o .env ou para os logs.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

from .config import DATA_DIR

SERVICE = "AlvaraRoboPrefeitura"


class VaultError(RuntimeError):
    pass


class SecretStore(Protocol):
    def get(self, name: str) -> str | None: ...
    def set(self, name: str, value: str) -> None: ...
    def delete(self, name: str) -> None: ...


class KeyringStore:
    def get(self, name: str) -> str | None:
        import keyring

        return keyring.get_password(SERVICE, name)

    def set(self, name: str, value: str) -> None:
        import keyring

        keyring.set_password(SERVICE, name, value)

    def delete(self, name: str) -> None:
        import keyring
        from keyring.errors import PasswordDeleteError

        try:
            keyring.delete_password(SERVICE, name)
        except PasswordDeleteError:
            pass


class MemoryStore:
    """Para os testes."""

    def __init__(self) -> None:
        self.data: dict[str, str] = {}

    def get(self, name: str) -> str | None:
        return self.data.get(name)

    def set(self, name: str, value: str) -> None:
        self.data[name] = value

    def delete(self, name: str) -> None:
        self.data.pop(name, None)


@dataclass
class RobotCredentials:
    robot_id: str
    name: str
    token: str
    private_key: RSAPrivateKey


class Vault:
    def __init__(self, store: SecretStore | None = None, data_dir: Path = DATA_DIR) -> None:
        self.store = store or KeyringStore()
        self.data_dir = data_dir
        self.key_file = data_dir / "robo.chave"
        self.info_file = data_dir / "robo.json"

    def save(self, robot_id: str, name: str, token: str, private_key: RSAPrivateKey) -> None:
        self.data_dir.mkdir(parents=True, exist_ok=True)
        file_key = Fernet.generate_key().decode()
        pem = private_key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
        )
        self.key_file.write_bytes(Fernet(file_key.encode()).encrypt(pem))
        self.store.set("token", token)
        self.store.set("chave-arquivo", file_key)
        self.info_file.write_text(json.dumps({"robot_id": robot_id, "name": name}, ensure_ascii=False), encoding="utf-8")

    def load(self) -> RobotCredentials:
        token = self.store.get("token")
        file_key = self.store.get("chave-arquivo")
        if not token or not file_key or not self.key_file.exists() or not self.info_file.exists():
            raise VaultError("Este computador ainda não foi ativado. Use 'ativar-robo' com o código das Configurações.")
        try:
            pem = Fernet(file_key.encode()).decrypt(self.key_file.read_bytes())
        except InvalidToken as exc:
            raise VaultError("A chave do robô não abre: ative este computador de novo.") from exc
        key = serialization.load_pem_private_key(pem, password=None)
        if not isinstance(key, RSAPrivateKey):
            raise VaultError("Chave do robô inválida: ative este computador de novo.")
        info = json.loads(self.info_file.read_text(encoding="utf-8"))
        return RobotCredentials(robot_id=info["robot_id"], name=info["name"], token=token, private_key=key)

    def is_activated(self) -> bool:
        try:
            self.load()
            return True
        except VaultError:
            return False

    def clear(self) -> None:
        self.store.delete("token")
        self.store.delete("chave-arquivo")
        for f in (self.key_file, self.info_file):
            if f.exists():
                f.unlink()
