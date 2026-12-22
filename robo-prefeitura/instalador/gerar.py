r"""Gera dist\<versão>\Instalar-Robo-Prefeitura.exe (Inno Setup 6).

    .venv\Scripts\python.exe instalador\gerar.py     (ou gerar-instalador.bat)

1. separa em dist\stage só o que o robô instalado usa (sem testes, .venv, calibragem nem seletores.json);
2. grava o .env com o endereço e a chave PÚBLICA do sistema (a mesma que o site já mostra; nunca a secreta);
3. desenha o ícone do programa;
4. embute o instalador oficial do Python 3.12 (guardado em instalador\cache; baixado do python.org só se
   faltar, com a assinatura da Python Software Foundation conferida);
5. compila instalador\robo-prefeitura.iss com o ISCC e escreve as notas da Release com o SHA-256.

A versão vem de robo/__init__.py (__version__). A Release no GitHub deve se chamar robo-v<versão> e ter o arquivo
Instalar-Robo-Prefeitura.exe: é de lá que o site baixa e que os robôs instalados se atualizam.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from robo import __version__  # noqa: E402
from robo.config import get_settings  # noqa: E402
from robo.icones import save_ico  # noqa: E402

PYTHON_VERSION = "3.12.10"
PYTHON_URL = f"https://www.python.org/ftp/python/{PYTHON_VERSION}/python-{PYTHON_VERSION}-amd64.exe"
ISS = ROOT / "instalador" / "robo-prefeitura.iss"
COPY = [
    "requirements.txt",
    "calibrar-robo.bat",
    "config/seletores.example.json",
    "instalador/instalar.ps1",
    "instalador/desinstalar.ps1",
]


def _iscc() -> Path:
    for base in (os.environ.get("LOCALAPPDATA", "") + r"\Programs", os.environ.get("ProgramFiles(x86)", ""), os.environ.get("ProgramFiles", "")):
        candidate = Path(base) / "Inno Setup 6" / "ISCC.exe"
        if base and candidate.is_file():
            return candidate
    raise SystemExit("Inno Setup 6 não encontrado. Instale com: winget install JRSoftware.InnoSetup --scope user")


def _public_key_only(key: str) -> None:
    """Só a chave pública do site vai no instalador."""
    if key.startswith("sb_publishable_"):
        return
    try:
        payload = key.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (IndexError, ValueError):
        claims = {}
    if claims.get("role") != "anon":
        raise SystemExit("A chave do banco não parece a chave PÚBLICA do site: o instalador não foi gerado.")


def _python_installer() -> Path:
    target = ROOT / "instalador" / "cache" / f"python-{PYTHON_VERSION}-amd64.exe"
    if not target.is_file():
        target.parent.mkdir(parents=True, exist_ok=True)
        print(f"Baixando {PYTHON_URL} ...")
        urllib.request.urlretrieve(PYTHON_URL, target)  # noqa: S310 - endereço fixo do python.org
    check = (
        f"$s = Get-AuthenticodeSignature -LiteralPath '{target}'; "
        "if ($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'Python Software Foundation') { exit 1 }"
    )
    if subprocess.run(["powershell", "-NoProfile", "-Command", check], check=False).returncode != 0:  # noqa: S603, S607
        target.unlink(missing_ok=True)
        raise SystemExit("A assinatura do instalador do Python não confere; arquivo descartado.")
    return target


def _stage() -> tuple[Path, str]:
    stage = ROOT / "dist" / "stage"
    if stage.exists():
        shutil.rmtree(stage)
    (stage / "robo").mkdir(parents=True)
    for src in sorted((ROOT / "robo").glob("*.py")):
        shutil.copy2(src, stage / "robo" / src.name)
    for rel in COPY:
        dst = stage / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / rel, dst)
    settings = get_settings()
    _public_key_only(settings.anon_key)
    (stage / ".env").write_text(
        "# Valores PÚBLICOS do sistema (os mesmos que o site usa). Gerado pelo gerar-instalador.\n"
        "# Nunca coloque aqui a chave secreta do banco nem senhas.\n"
        f"ALVARA_SUPABASE_URL={settings.supabase_url}\n"
        f"ALVARA_SUPABASE_ANON_KEY={settings.anon_key}\n"
        f"ALVARA_SITE_URL={settings.site_url}\n"
        f"ALVARA_UPDATE_REPO={settings.update_repo}\n",
        encoding="utf-8",
    )
    save_ico(stage / "instalador" / "robo-prefeitura.ico")
    return stage, settings.site_url


def build() -> Path:
    stage, site_url = _stage()
    python_exe = _python_installer()
    out_dir = ROOT / "dist" / __version__
    out_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        str(_iscc()),
        "/Q",
        f"/DAppVersion={__version__}",
        f"/DStageDir={stage}",
        f"/DPythonExe={python_exe}",
        f"/DOutputDir={out_dir}",
        f"/DSiteUrl={site_url}",
        str(ISS),
    ]
    if subprocess.run(cmd, check=False).returncode != 0:  # noqa: S603
        raise SystemExit("Falha ao compilar o instalador.")
    shutil.rmtree(stage, ignore_errors=True)
    exe = out_dir / "Instalar-Robo-Prefeitura.exe"
    sha = hashlib.sha256(exe.read_bytes()).hexdigest()
    (out_dir / "NOTAS-DA-RELEASE.md").write_text(
        f"Robô da Prefeitura {__version__}\n\n"
        "Baixe **Instalar-Robo-Prefeitura.exe**, abra e siga as telas. Tenha à mão o código de ativação "
        "(no sistema: Configurações → Prefeitura (taxas) → Ativar o robô, ou Adicionar computador se já houver outro).\n\n"
        "Robôs já instalados se atualizam sozinhos.\n\n"
        f"SHA-256: {sha}\n",
        encoding="utf-8",
    )
    return exe


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    exe = build()
    size = exe.stat().st_size / (1024 * 1024)
    print(f"\nInstalador gerado: {exe} ({size:.0f} MB)")
    print(f"Release no GitHub: nome robo-v{__version__}, arquivo Instalar-Robo-Prefeitura.exe")
    print(f"Notas da Release (com o SHA-256): {exe.parent / 'NOTAS-DA-RELEASE.md'}")
