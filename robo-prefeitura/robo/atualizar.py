"""Atualização automática do robô instalado, a partir das Releases do GitHub.

- Procura a Release mais nova com nome de versão robo-vX.Y.Z e o arquivo Instalar-Robo-Prefeitura.exe.
- Só baixa de https://github.com/<repositório>/releases/download/... e confere o tamanho, o SHA-256 informado pelo
  GitHub (ou a linha "SHA-256: ..." nas notas da Release) e se é um programa do Windows. Arquivo que não confere é
  apagado e nada é instalado. Release sem SHA-256 não é instalada.
- O instalador roda escondido (/VERYSILENT /FROMUPDATER=1): espera este robô desligar, troca os arquivos e liga o
  robô de novo. A mesma versão não é tentada de novo antes de 6 horas (se a instalação falhar, não fica em ciclo).
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

import httpx

from . import __version__
from .config import DATA_DIR, Settings

log = logging.getLogger("robo.atualizar")

ASSET_NAME = "Instalar-Robo-Prefeitura.exe"
TAG = re.compile(r"^robo-v(\d+)\.(\d+)\.(\d+)$")
_BODY_SHA = re.compile(r"sha-?256[^0-9a-f]{0,40}([0-9a-f]{64})", re.IGNORECASE)
UPDATES_DIR = DATA_DIR / "atualizacoes"
RETRY_AFTER = timedelta(hours=6)
MAX_SIZE = 200 * 1024 * 1024


class UpdateError(RuntimeError):
    pass


@dataclass(frozen=True)
class Release:
    version: str
    url: str
    sha256: str | None
    size: int


def parse_version(text: str) -> tuple[int, int, int]:
    m = re.search(r"(\d+)\.(\d+)\.(\d+)", text or "")
    return (int(m.group(1)), int(m.group(2)), int(m.group(3))) if m else (0, 0, 0)


def is_newer(candidate: str, current: str = __version__) -> bool:
    return parse_version(candidate) > parse_version(current)


def official_download_url(url: str, repo: str) -> bool:
    """Só o endereço de download das Releases do repositório configurado."""
    p = urlparse(url or "")
    return (
        p.scheme == "https"
        and (p.hostname or "").lower() == "github.com"
        and p.path.lower().startswith(f"/{repo.lower()}/releases/download/")
    )


def pick_release(releases: list[dict], repo: str) -> Release | None:
    """A versão mais nova publicada (sem rascunho nem pré-lançamento) que tem o instalador."""
    best: Release | None = None
    for data in releases or []:
        if not isinstance(data, dict) or data.get("draft") or data.get("prerelease"):
            continue
        m = TAG.match(data.get("tag_name") or "")
        if not m:
            continue
        for asset in data.get("assets") or []:
            if asset.get("name") != ASSET_NAME:
                continue
            url = asset.get("browser_download_url") or ""
            if not official_download_url(url, repo):
                continue
            digest = (asset.get("digest") or "").lower()
            sha = digest.removeprefix("sha256:") if re.fullmatch(r"sha256:[0-9a-f]{64}", digest) else None
            if sha is None:
                found = _BODY_SHA.search(data.get("body") or "")
                sha = found.group(1).lower() if found else None
            release = Release(".".join(m.groups()), url, sha, int(asset.get("size") or 0))
            if best is None or parse_version(release.version) > parse_version(best.version):
                best = release
    return best


def _client() -> httpx.Client:
    return httpx.Client(
        timeout=httpx.Timeout(30, read=60),
        follow_redirects=True,
        headers={"User-Agent": f"AlvaraRoboPrefeitura/{__version__}", "Accept": "application/vnd.github+json"},
    )


def find_update(settings: Settings, client: httpx.Client | None = None, current: str = __version__) -> Release | None:
    """A versão nova disponível, ou None se esta já é a mais nova."""
    own = client is None
    client = client or _client()
    try:
        resp = client.get(f"https://api.github.com/repos/{settings.update_repo}/releases", params={"per_page": 20})
    except httpx.HTTPError as exc:
        raise UpdateError(f"Não consegui procurar atualização ({exc.__class__.__name__}).") from exc
    finally:
        if own:
            client.close()
    if resp.status_code != 200:
        raise UpdateError(f"Não consegui procurar atualização (GitHub respondeu {resp.status_code}).")
    release = pick_release(resp.json(), settings.update_repo)
    return release if release and is_newer(release.version, current) else None


def download(release: Release, client: httpx.Client | None = None, folder: Path = UPDATES_DIR) -> Path:
    """Baixa e confere o instalador. Devolve o caminho; se algo não conferir, apaga e levanta UpdateError."""
    if not release.sha256:
        raise UpdateError(f"A versão {release.version} não informa o SHA-256: não vou instalar.")
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"Instalar-Robo-Prefeitura-{release.version}.exe"
    partial = folder / f"Instalar-Robo-Prefeitura-{release.version}.parcial"
    own = client is None
    client = client or _client()
    digest = hashlib.sha256()
    size = 0
    head = b""
    try:
        with client.stream("GET", release.url) as resp:
            if resp.status_code != 200:
                raise UpdateError(f"Não consegui baixar a versão {release.version} (resposta {resp.status_code}).")
            with partial.open("wb") as f:
                for chunk in resp.iter_bytes():
                    size += len(chunk)
                    if size > MAX_SIZE:
                        raise UpdateError("O arquivo da versão nova é grande demais: não vou instalar.")
                    if len(head) < 2:
                        head += chunk[: 2 - len(head)]
                    digest.update(chunk)
                    f.write(chunk)
        if release.size and size != release.size:
            raise UpdateError("O arquivo baixado veio incompleto. Nada foi instalado.")
        if digest.hexdigest() != release.sha256:
            raise UpdateError("O arquivo baixado não confere com o SHA-256 da Release. Nada foi instalado.")
        if head != b"MZ":
            raise UpdateError("O arquivo baixado não é um instalador do Windows. Nada foi instalado.")
        partial.replace(target)
    except httpx.HTTPError as exc:
        raise UpdateError(f"Não consegui baixar a versão {release.version} ({exc.__class__.__name__}).") from exc
    finally:
        partial.unlink(missing_ok=True)
        if own:
            client.close()
    for old in folder.glob("Instalar-Robo-Prefeitura-*.exe"):
        if old != target:
            old.unlink(missing_ok=True)
    return target


def _attempt_file(folder: Path) -> Path:
    return folder / "ultima-tentativa.json"


def recently_tried(version: str, folder: Path = UPDATES_DIR, now: datetime | None = None) -> bool:
    try:
        data = json.loads(_attempt_file(folder).read_text(encoding="utf-8"))
        when = datetime.fromisoformat(data["at"])
    except (OSError, ValueError, KeyError, TypeError):
        return False
    now = now or datetime.now(timezone.utc)
    return data.get("version") == version and now - when < RETRY_AFTER


def remember_attempt(version: str, folder: Path = UPDATES_DIR, now: datetime | None = None) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    now = now or datetime.now(timezone.utc)
    _attempt_file(folder).write_text(json.dumps({"version": version, "at": now.isoformat()}), encoding="utf-8")


def launch_installer(path: Path) -> None:
    """Roda o instalador escondido, separado deste robô (que desliga logo em seguida)."""
    log_file = DATA_DIR / "logs" / "atualizacao.log"
    log_file.parent.mkdir(parents=True, exist_ok=True)
    flags = 0
    if sys.platform == "win32":
        flags = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP
    subprocess.Popen(  # noqa: S603 - instalador conferido por SHA-256
        [str(path), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-", "/FROMUPDATER=1", f"/LOG={log_file}"],
        creationflags=flags,
        close_fds=True,
    )
