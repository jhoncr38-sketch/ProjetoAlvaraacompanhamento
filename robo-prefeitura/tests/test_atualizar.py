"""Atualização automática: escolher a Release, baixar e conferir (nada sai da máquina: transporte simulado)."""

from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from robo import atualizar
from robo.config import get_settings

REPO = "jhoncr38-sketch/ProjetoAlvaraacompanhamento"
BASE = f"https://github.com/{REPO}/releases/download"
EXE = b"MZ" + b"\x90" * 4000
SHA = hashlib.sha256(EXE).hexdigest()


def settings():
    return get_settings({"ALVARA_SUPABASE_URL": "https://abc.supabase.co", "ALVARA_SUPABASE_ANON_KEY": "sb_publishable_x"})


def release(tag, *, name=atualizar.ASSET_NAME, digest=f"sha256:{SHA}", body="", draft=False, prerelease=False, url=None, size=len(EXE)):
    return {
        "tag_name": tag,
        "draft": draft,
        "prerelease": prerelease,
        "body": body,
        "assets": [
            {
                "name": name,
                "browser_download_url": url or f"{BASE}/{tag}/{name}",
                "digest": digest,
                "size": size,
            }
        ],
    }


def test_escolhe_a_versao_mais_nova_do_robo_e_ignora_o_resto():
    data = [
        release("robo-v1.0.0"),
        release("robo-v1.2.0"),
        release("robo-v1.10.0", draft=True),
        release("robo-v1.9.0", prerelease=True),
        release("v2.0.0"),  # não é do robô
        release("robo-v1.5.0", name="Outro.exe"),
        release("robo-v1.6.0", url="https://exemplo.invalid/Instalar-Robo-Prefeitura.exe"),
    ]
    picked = atualizar.pick_release(data, REPO)
    assert picked is not None
    assert picked.version == "1.2.0"
    assert picked.sha256 == SHA
    assert picked.url == f"{BASE}/robo-v1.2.0/{atualizar.ASSET_NAME}"


def test_sha_das_notas_quando_o_github_nao_informa():
    data = [release("robo-v1.1.0", digest="", body=f"Correções.\n\nSHA-256: {SHA.upper()}\n")]
    picked = atualizar.pick_release(data, REPO)
    assert picked is not None and picked.sha256 == SHA
    sem_sha = atualizar.pick_release([release("robo-v1.1.0", digest="")], REPO)
    assert sem_sha is not None and sem_sha.sha256 is None


def test_comparacao_de_versoes():
    assert atualizar.is_newer("1.0.1", "1.0.0")
    assert atualizar.is_newer("1.10.0", "1.9.9")
    assert not atualizar.is_newer("1.0.0", "1.0.0")
    assert not atualizar.is_newer("0.9.0", "1.0.0")


def client_for(routes):
    def handler(request: httpx.Request) -> httpx.Response:
        key = (request.method, str(request.url).split("?")[0])
        if key not in routes:
            return httpx.Response(404)
        status, content = routes[key]
        if isinstance(content, (list, dict)):
            return httpx.Response(status, json=content)
        return httpx.Response(status, content=content)

    return httpx.Client(transport=httpx.MockTransport(handler), follow_redirects=True)


def test_find_update_so_devolve_versao_mais_nova():
    api = f"https://api.github.com/repos/{REPO}/releases"
    with client_for({("GET", api): (200, [release("robo-v1.3.0")])}) as c:
        found = atualizar.find_update(settings(), c, current="1.0.0")
        assert found is not None and found.version == "1.3.0"
        assert atualizar.find_update(settings(), c, current="1.3.0") is None
    with client_for({("GET", api): (403, {"message": "rate limit"})}) as c:
        with pytest.raises(atualizar.UpdateError, match="403"):
            atualizar.find_update(settings(), c, current="1.0.0")


def test_baixa_confere_e_apaga_as_versoes_antigas(tmp_path):
    (tmp_path / "Instalar-Robo-Prefeitura-0.9.0.exe").write_bytes(b"velho")
    rel = atualizar.Release("1.3.0", f"{BASE}/robo-v1.3.0/{atualizar.ASSET_NAME}", SHA, len(EXE))
    with client_for({("GET", rel.url): (200, EXE)}) as c:
        path = atualizar.download(rel, c, folder=tmp_path)
    assert path.read_bytes() == EXE
    assert sorted(p.name for p in tmp_path.iterdir()) == ["Instalar-Robo-Prefeitura-1.3.0.exe"]


@pytest.mark.parametrize(
    ("content", "sha", "size", "erro"),
    [
        (b"MZ" + b"\x00" * 4000, SHA, len(EXE), "não confere"),  # arquivo trocado
        (EXE[:100], SHA, len(EXE), "incompleto"),
        (b"XX" + EXE[2:], hashlib.sha256(b"XX" + EXE[2:]).hexdigest(), len(EXE), "não é um instalador"),
    ],
)
def test_arquivo_que_nao_confere_e_apagado(tmp_path, content, sha, size, erro):
    rel = atualizar.Release("1.3.0", f"{BASE}/robo-v1.3.0/{atualizar.ASSET_NAME}", sha, size)
    with client_for({("GET", rel.url): (200, content)}) as c:
        with pytest.raises(atualizar.UpdateError, match=erro):
            atualizar.download(rel, c, folder=tmp_path)
    assert list(tmp_path.iterdir()) == []


def test_sem_sha_nao_baixa(tmp_path):
    rel = atualizar.Release("1.3.0", f"{BASE}/robo-v1.3.0/{atualizar.ASSET_NAME}", None, len(EXE))
    with pytest.raises(atualizar.UpdateError, match="SHA-256"):
        atualizar.download(rel, httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(500))), folder=tmp_path)
    assert not tmp_path.exists() or list(tmp_path.iterdir()) == []


def test_mesma_versao_nao_e_tentada_de_novo_antes_de_6_horas(tmp_path):
    now = datetime(2026, 12, 21, 9, 0, tzinfo=timezone.utc)
    assert not atualizar.recently_tried("1.3.0", tmp_path, now)
    atualizar.remember_attempt("1.3.0", tmp_path, now)
    assert atualizar.recently_tried("1.3.0", tmp_path, now + timedelta(hours=5))
    assert not atualizar.recently_tried("1.3.0", tmp_path, now + timedelta(hours=7))
    assert not atualizar.recently_tried("1.4.0", tmp_path, now)


def test_configuracao_do_repositorio_e_do_site():
    s = settings()
    assert s.update_repo == REPO
    assert s.site_url.startswith("https://")
    from robo.config import ConfigError

    with pytest.raises(ConfigError):
        get_settings({"ALVARA_SUPABASE_URL": "https://abc.supabase.co", "ALVARA_SUPABASE_ANON_KEY": "k", "ALVARA_UPDATE_REPO": "../x"})
    with pytest.raises(ConfigError):
        get_settings({"ALVARA_SUPABASE_URL": "https://abc.supabase.co", "ALVARA_SUPABASE_ANON_KEY": "k", "ALVARA_SITE_URL": "http://x"})
