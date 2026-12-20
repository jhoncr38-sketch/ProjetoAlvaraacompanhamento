from __future__ import annotations

import pytest

from robo import parse
from robo.config import ConfigError, get_settings
from robo.crypto import SealError, generate_keypair, open_secret, seal_for_tests, token_hash
from robo.vault import MemoryStore, Vault, VaultError


@pytest.mark.parametrize(
    "text, expected",
    [("R$ 1.234,56", "1234.56"), ("601,50", "601.50"), ("-3,88", "-3.88"), ("(3,88)", "-3.88"), ("", None), ("-", None), ("1.500", "1500.00")],
)
def test_valores_em_reais(text, expected):
    assert parse.parse_money(text) == expected


def test_datas_e_identificadores():
    assert parse.parse_date("10/09/2026") == "2026-09-10"
    assert parse.parse_date("31/02/2026") is None
    assert parse.only_alnum("001.234-5") == "0012345"
    assert parse.only_alnum("11.222.333/0001-81") == "11222333000181"


def test_cabecalhos_do_extrato():
    headers = ["", "Tributo", "Exercício", "Parcela", "Cód. Lacto", "Vencimento", "Vlr Lançado", "Vlr Atualizado", "Jur/Mul/Desc", "Total", "Atraso", "Situação"]
    m = parse.map_headers(headers)
    assert list(m.values()) == [
        "tax_name", "fiscal_year", "installment", "entry_code", "due_date", "launched_amount",
        "updated_amount", "charges_amount", "total", "days_overdue", "municipal_status",
    ]
    assert parse.row_to_item(m, ["", "TLFF", "2026", "01", "0009102", "10/03/2026", "", "", "", "148,81", "", ""]) == {
        "tax_name": "TLFF", "fiscal_year": 2026, "installment": "1", "entry_code": "0009102", "due_date": "2026-03-10", "total": "148.81",
    }


def test_chave_publica_sem_partes_privadas_e_senha_abre_so_com_a_chave_certa():
    key, jwk = generate_keypair()
    assert jwk["kty"] == "RSA" and not ({"d", "p", "q", "dp", "dq", "qi"} & set(jwk))
    sealed = seal_for_tests(jwk, "senha-ficticia-çã")
    assert len(sealed) == 344
    assert open_secret(key, sealed) == "senha-ficticia-çã"
    other, _ = generate_keypair()
    with pytest.raises(SealError):
        open_secret(other, sealed)
    assert len(token_hash("x")) == 64


def test_cofre_guarda_e_abre(tmp_path):
    key, _ = generate_keypair()
    store = MemoryStore()
    vault = Vault(store, tmp_path)
    with pytest.raises(VaultError):
        vault.load()
    vault.save("robo-1", "Robô de teste", "token-ficticio", key)
    assert b"PRIVATE KEY" not in (tmp_path / "robo.chave").read_bytes()  # chave privada trancada no disco
    creds = vault.load()
    assert creds.token == "token-ficticio" and creds.robot_id == "robo-1"
    store.delete("chave-arquivo")
    with pytest.raises(VaultError):
        vault.load()


def test_configuracao_so_aceita_o_portal_oficial_e_a_chave_publica():
    ok = {"ALVARA_SUPABASE_URL": "https://abc.supabase.co", "ALVARA_SUPABASE_ANON_KEY": "sb_publishable_x"}
    assert get_settings(ok).portal_host == "portal.teresina.pi.gov.br"
    with pytest.raises(ConfigError):
        get_settings({**ok, "ALVARA_PORTAL_LOGIN_URL": "https://site-qualquer.com/login"})
    with pytest.raises(ConfigError):
        get_settings({**ok, "ALVARA_PORTAL_LOGIN_URL": "http://portal.teresina.pi.gov.br/portal-web/paginas/login/"})
    with pytest.raises(ConfigError):
        get_settings({**ok, "ALVARA_SUPABASE_ANON_KEY": "sb_secret_x"})


def test_robo_novo_com_banco_sem_guias_continua_buscando():
    import httpx

    from robo.api import RobotApi
    from robo.config import Settings

    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = request.read().decode()
        calls.append(body)
        if "p_kinds" in body:
            return httpx.Response(404, json={"code": "PGRST202", "message": "Could not find the function"})
        return httpx.Response(200, json={"job_id": "j1", "kind": "consulta"})

    api = RobotApi(Settings(supabase_url="https://teste.supabase.co", anon_key="sb_publishable_x"), token="t",
                   client=httpx.Client(transport=httpx.MockTransport(handler)))
    assert api.claim() == {"job_id": "j1", "kind": "consulta"}
    assert api.claim()["job_id"] == "j1"
    assert ["p_kinds" in c for c in calls] == [True, False, False]  # tenta uma vez; depois só o pedido antigo


def test_robo_novo_com_banco_sem_a_lista_do_extrato_ainda_entrega_o_pdf():
    import httpx

    from robo.api import RobotApi
    from robo.config import Settings

    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = request.read().decode()
        calls.append(body)
        if "p_items" in body:
            return httpx.Response(404, json={"code": "PGRST202", "message": "Could not find the function"})
        return httpx.Response(200, json={})

    api = RobotApi(Settings(supabase_url="https://teste.supabase.co", anon_key="sb_publishable_x"), token="t",
                   client=httpx.Client(transport=httpx.MockTransport(handler)))
    api.finish_statement("j1", "emitido", pdf_base64="JVBERi0=", items=[{"entry_code": "1"}], complete=True, registration="1")
    api.finish_statement("j2", "emitido", pdf_base64="JVBERi0=", items=[], complete=True, registration="1")
    assert ["p_items" in c for c in calls] == [True, False, False]  # tenta uma vez; depois só o PDF, como antes
    assert all("JVBERi0=" in c for c in calls)
