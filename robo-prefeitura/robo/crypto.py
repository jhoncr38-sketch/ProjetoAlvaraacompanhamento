"""Chaves do robô e abertura das senhas trancadas no site (RSA-OAEP com SHA-256, igual ao WebCrypto)."""

from __future__ import annotations

import base64
import hashlib
import secrets

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey

OAEP = padding.OAEP(mgf=padding.MGF1(algorithm=hashes.SHA256()), algorithm=hashes.SHA256(), label=None)


class SealError(RuntimeError):
    pass


def _b64url_uint(value: int) -> str:
    raw = value.to_bytes((value.bit_length() + 7) // 8, "big")
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def generate_keypair() -> tuple[RSAPrivateKey, dict]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    numbers = key.public_key().public_numbers()
    jwk = {"kty": "RSA", "n": _b64url_uint(numbers.n), "e": _b64url_uint(numbers.e), "alg": "RSA-OAEP-256"}
    return key, jwk


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def open_secret(private_key: RSAPrivateKey, sealed_b64: str) -> str:
    try:
        return private_key.decrypt(base64.b64decode(sealed_b64, validate=True), OAEP).decode("utf-8")
    except Exception as exc:  # noqa: BLE001 - qualquer falha vira a mesma mensagem, sem detalhes da senha
        raise SealError("Não consegui abrir a senha guardada. Configure a senha da empresa de novo.") from exc


def seal_for_tests(jwk: dict, secret: str) -> str:
    """Tranca como o site faz (só para os testes)."""
    n = int.from_bytes(base64.urlsafe_b64decode(jwk["n"] + "=="), "big")
    e = int.from_bytes(base64.urlsafe_b64decode(jwk["e"] + "=="), "big")
    public = rsa.RSAPublicNumbers(e, n).public_key()
    return base64.b64encode(public.encrypt(secret.encode("utf-8"), OAEP)).decode()
