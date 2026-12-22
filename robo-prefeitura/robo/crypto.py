"""Chaves do robô e abertura das senhas trancadas no site (RSA-OAEP com SHA-256, igual ao WebCrypto).

Também passa a chave das senhas de um computador para outro: a chave vai trancada com AES-256-GCM, e a chave AES
vai trancada (RSA-OAEP) para a chave própria do computador que recebe. O banco só repassa: não consegue abrir."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.asymmetric.rsa import RSAPrivateKey, RSAPublicKey
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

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


def _b64url_int(text: str) -> int:
    return int.from_bytes(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)), "big")


def public_from_jwk(jwk: dict) -> RSAPublicKey:
    if not isinstance(jwk, dict) or jwk.get("kty") != "RSA" or "d" in jwk:
        raise SealError("Chave pública inválida.")
    return rsa.RSAPublicNumbers(_b64url_int(jwk["e"]), _b64url_int(jwk["n"])).public_key()


def same_key(private_key: RSAPrivateKey | None, jwk: dict | None) -> bool:
    """A chave privada é a par desta chave pública (JWK)?"""
    if private_key is None or not isinstance(jwk, dict):
        return False
    try:
        numbers = private_key.public_key().public_numbers()
        return numbers.n == _b64url_int(jwk["n"]) and numbers.e == _b64url_int(jwk["e"])
    except (KeyError, ValueError, TypeError):
        return False


_KEY_LABEL = b"alvara-chave-das-senhas"


def seal_key(recipient_jwk: dict, key: RSAPrivateKey) -> str:
    """Tranca a chave das senhas para outro computador (só ele abre, com a chave própria dele)."""
    pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    aes = AESGCM.generate_key(bit_length=256)
    nonce = os.urandom(12)
    box = {
        "v": 1,
        "k": base64.b64encode(public_from_jwk(recipient_jwk).encrypt(aes, OAEP)).decode(),
        "n": base64.b64encode(nonce).decode(),
        "c": base64.b64encode(AESGCM(aes).encrypt(nonce, pem, _KEY_LABEL)).decode(),
    }
    return base64.b64encode(json.dumps(box, separators=(",", ":")).encode()).decode()


def open_key(own_key: RSAPrivateKey, sealed_b64: str) -> RSAPrivateKey:
    """Abre a chave das senhas que outro computador trancou para este."""
    try:
        box = json.loads(base64.b64decode(sealed_b64, validate=True))
        aes = own_key.decrypt(base64.b64decode(box["k"]), OAEP)
        pem = AESGCM(aes).decrypt(base64.b64decode(box["n"]), base64.b64decode(box["c"]), _KEY_LABEL)
        key = serialization.load_pem_private_key(pem, password=None)
    except Exception as exc:  # noqa: BLE001 - qualquer falha vira a mesma mensagem
        raise SealError("Não consegui abrir a chave das senhas que chegou de outro computador.") from exc
    if not isinstance(key, RSAPrivateKey):
        raise SealError("A chave das senhas que chegou não é válida.")
    return key


def seal_for_tests(jwk: dict, secret: str) -> str:
    """Tranca como o site faz (só para os testes)."""
    return base64.b64encode(public_from_jwk(jwk).encrypt(secret.encode("utf-8"), OAEP)).decode()
