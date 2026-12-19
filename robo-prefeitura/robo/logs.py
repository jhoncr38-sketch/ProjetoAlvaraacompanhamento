"""Log do robô em arquivo, sem segredos: senha, token e cabeçalhos de autorização são apagados antes de gravar."""

from __future__ import annotations

import logging
import re
from logging.handlers import RotatingFileHandler

from .config import DATA_DIR

_SECRETS: set[str] = set()
_PATTERNS = [re.compile(r"(Bearer\s+)\S+", re.I), re.compile(r"(p_token['\"]?\s*[:=]\s*['\"]?)[^'\",\s}]+", re.I)]


def register_secret(value: str | None) -> None:
    if value and len(value) >= 4:
        _SECRETS.add(value)


def forget_secret(value: str | None) -> None:
    _SECRETS.discard(value or "")


def redact(text: str) -> str:
    for s in sorted(_SECRETS, key=len, reverse=True):
        text = text.replace(s, "[oculto]")
    for p in _PATTERNS:
        text = p.sub(r"\1[oculto]", text)
    return text


class RedactingFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        return redact(super().format(record))


def setup(verbose: bool = True) -> logging.Logger:
    logger = logging.getLogger("robo")
    if logger.handlers:
        return logger
    logger.setLevel(logging.INFO)
    fmt = RedactingFormatter("%(asctime)s %(levelname)s %(message)s", "%d/%m/%Y %H:%M:%S")
    try:
        (DATA_DIR / "logs").mkdir(parents=True, exist_ok=True)
        fh = RotatingFileHandler(DATA_DIR / "logs" / "robo.log", maxBytes=1_000_000, backupCount=5, encoding="utf-8")
        fh.setFormatter(fmt)
        logger.addHandler(fh)
    except OSError:
        pass
    if verbose:
        sh = logging.StreamHandler()
        sh.setFormatter(RedactingFormatter("%(asctime)s  %(message)s", "%H:%M:%S"))
        logger.addHandler(sh)
    return logger
