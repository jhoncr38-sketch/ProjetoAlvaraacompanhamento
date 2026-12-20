"""Um robô por vez neste usuário do Windows.

O robô ligado (ícone ao lado do relógio ou janela de iniciar/acompanhar) segura um mutex com o nome
config.MUTEX_NAME. Uma segunda cópia não liga, e o instalador procura esse nome para desligar o robô
antes de trocar os arquivos.
"""

from __future__ import annotations

import sys

from .config import MUTEX_NAME

_ERROR_ALREADY_EXISTS = 183


def _kernel32():  # pragma: no cover - só no Windows
    import ctypes
    from ctypes import wintypes

    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateMutexW.restype = wintypes.HANDLE
    k.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    k.CloseHandle.restype = wintypes.BOOL
    k.CloseHandle.argtypes = [wintypes.HANDLE]
    return k


class SingleInstance:
    """Segura o mutex enquanto existir. Fora do Windows (testes), não trava nada."""

    def __init__(self, handle: int | None) -> None:
        self._handle = handle

    def release(self) -> None:
        if self._handle and sys.platform == "win32":
            _kernel32().CloseHandle(self._handle)
        self._handle = None


def acquire(name: str = MUTEX_NAME) -> SingleInstance | None:
    """Devolve a trava, ou None se outro robô já está ligado neste usuário do Windows."""
    if sys.platform != "win32":
        return SingleInstance(None)
    import ctypes

    k = _kernel32()
    handle = k.CreateMutexW(None, False, name)
    if not handle:
        return None
    if ctypes.get_last_error() == _ERROR_ALREADY_EXISTS:
        k.CloseHandle(handle)
        return None
    return SingleInstance(handle)
