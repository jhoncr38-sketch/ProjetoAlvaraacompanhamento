"""Configuração do robô. Só valores públicos ficam em arquivo; segredos ficam no cofre do Windows (vault.py)."""

from __future__ import annotations

import os
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "AlvaraRoboPrefeitura"

# Sinais entre o robô ligado, o ícone, o instalador e o desinstalador (arquivos em DATA_DIR).
STOP_FLAG = DATA_DIR / "parar.flag"  # o robô termina a tarefa atual e desliga
SHOW_BROWSER_FLAG = DATA_DIR / "mostrar-navegador.flag"  # as próximas tarefas abrem o navegador visível
LOG_FILE = DATA_DIR / "logs" / "robo.log"
# Um robô por vez neste usuário do Windows (o instalador procura este nome para desligá-lo antes de trocar arquivos).
MUTEX_NAME = "Local\\AlvaraRoboPrefeitura"

DEFAULT_SITE_URL = "https://projeto-alvaraacompanhamento.vercel.app"
# Releases deste repositório: de onde o robô instalado baixa as versões novas (Instalar-Robo-Prefeitura.exe).
DEFAULT_UPDATE_REPO = "jhoncr38-sketch/ProjetoAlvaraacompanhamento"

OFFICIAL_HOST = "portal.teresina.pi.gov.br"
OFFICIAL_LOGIN_URL = f"https://{OFFICIAL_HOST}/portal-web/paginas/login/"


class ConfigError(RuntimeError):
    pass


def allowed_portal_host(host: str) -> bool:
    """Só o portal oficial; nos testes, um endereço que não existe na internet (*.invalid)."""
    host = (host or "").lower()
    return host == OFFICIAL_HOST or host.endswith(".invalid")


@dataclass(frozen=True)
class Settings:
    supabase_url: str
    anon_key: str
    portal_login_url: str = OFFICIAL_LOGIN_URL
    poll_seconds: float = 8.0
    step_timeout_ms: int = 30_000
    site_url: str = DEFAULT_SITE_URL
    update_repo: str = DEFAULT_UPDATE_REPO

    @property
    def portal_host(self) -> str:
        return urlparse(self.portal_login_url).hostname or ""


def read_env_file(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    if not path.exists():
        return values
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def get_settings(env: dict[str, str] | None = None) -> Settings:
    """Lê robo-prefeitura/.env; se faltar, usa o endereço e a chave PÚBLICA do site (../.env, VITE_*)."""
    if env is None:
        site = read_env_file(ROOT.parent / ".env")
        own = read_env_file(ROOT / ".env")
        env = {
            "ALVARA_SUPABASE_URL": site.get("VITE_SUPABASE_URL", ""),
            "ALVARA_SUPABASE_ANON_KEY": site.get("VITE_SUPABASE_ANON_KEY", ""),
            **{k: v for k, v in own.items() if v},
            **{k: v for k, v in os.environ.items() if k.startswith("ALVARA_") and v},
        }
    url = env.get("ALVARA_SUPABASE_URL", "").rstrip("/")
    key = env.get("ALVARA_SUPABASE_ANON_KEY", "")
    if not re.match(r"^https://[a-z0-9-]+\.supabase\.co$", url):
        raise ConfigError("Endereço do banco ausente ou inválido (ALVARA_SUPABASE_URL).")
    if not key:
        raise ConfigError("Chave pública do banco ausente (ALVARA_SUPABASE_ANON_KEY).")
    if key.startswith("sb_secret_") or "service_role" in key:
        raise ConfigError("Use a chave PÚBLICA do site, nunca a chave secreta do banco.")
    login_url = env.get("ALVARA_PORTAL_LOGIN_URL") or OFFICIAL_LOGIN_URL
    parsed = urlparse(login_url)
    if parsed.scheme != "https" or not allowed_portal_host(parsed.hostname or ""):
        raise ConfigError("O robô só entra no portal oficial da Prefeitura de Teresina.")
    site_url = (env.get("ALVARA_SITE_URL") or DEFAULT_SITE_URL).rstrip("/")
    if urlparse(site_url).scheme != "https":
        raise ConfigError("Endereço do sistema inválido (ALVARA_SITE_URL).")
    update_repo = env.get("ALVARA_UPDATE_REPO") or DEFAULT_UPDATE_REPO
    if not re.match(r"^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$", update_repo):
        raise ConfigError("Repositório de atualizações inválido (ALVARA_UPDATE_REPO).")
    return Settings(
        supabase_url=url,
        anon_key=key,
        portal_login_url=login_url,
        poll_seconds=float(env.get("ALVARA_POLL_SECONDS") or 8),
        step_timeout_ms=int(env.get("ALVARA_STEP_TIMEOUT_MS") or 30_000),
        site_url=site_url,
        update_repo=update_repo,
    )
