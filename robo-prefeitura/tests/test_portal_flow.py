"""Fluxo completo no portal simulado, com dados fictícios (inclui o cenário da gravação)."""

from __future__ import annotations

from dataclasses import replace
from decimal import Decimal

import pytest
from playwright.sync_api import sync_playwright

from robo.config import Settings
from robo.portal import (
    STEP_CADASTRO,
    STEP_EXTRATO,
    STEP_LOGIN,
    STEP_OPEN,
    Cancelled,
    Job,
    NeedsIntervention,
    PasswordRejected,
    PortalError,
    run_search,
)
from tests.mock_portal import LOGIN, Cadastro, MockPortal, Row

CNPJ = "11222333000181"
SETTINGS = Settings(supabase_url="https://teste.supabase.co", anon_key="chave-publica", portal_login_url=LOGIN, step_timeout_ms=4000)

LIC_3 = Row("TAXA LICENCA OPERACAO", 2026, "3", "0004471", "10/09/2026", "520,00", "560,12", "41,38", "601,50", "100")
TLFF_1 = Row("TLFF", 2026, "1", "0009102", "10/03/2026", "130,00", "139,40", "9,41", "148,81", "284")
LIC_4_2027 = Row("TAXA LICENCA OPERACAO", 2027, "4", "0004472", "10/01/2027", "520,00", "520,00", "0,00", "520,00", "")


def gravacao() -> MockPortal:
    return MockPortal(
        cnpj=CNPJ,
        cadastros=[Cadastro("Pessoa", CNPJ, "", "FULANO FICTICIO"), Cadastro("Empresa", CNPJ, "001234-5")],
        rows=[LIC_3, TLFF_1, LIC_4_2027],
    )


def job(**kw) -> Job:
    base = Job(job_id="job-1", company_id="emp-1", cnpj=CNPJ, legal_name="Empresa Fictícia", registration="", fiscal_years=[2026], sealed_secret="x")
    return replace(base, **kw)


@pytest.fixture(scope="module")
def pw():
    with sync_playwright() as p:
        yield p


def search(pw, mock: MockPortal, j: Job, secret: str = "senha-ficticia", report=None):
    steps: list[str] = []
    result = run_search(pw, SETTINGS, j, secret, report or steps.append, context_hook=mock.install)
    return result, steps


def test_gravacao_escolhe_empresa_e_importa_2026(pw):
    mock = gravacao()
    result, steps = search(pw, mock, job())
    assert steps == [STEP_OPEN, STEP_LOGIN, STEP_CADASTRO, STEP_EXTRATO]
    assert result.registration == "0012345"  # a linha "Empresa", não a "Pessoa" com o mesmo CNPJ
    assert result.complete is True
    by_tax = {(i["tax_name"], i["installment"]): i for i in result.items}
    assert set(by_tax) == {("TAXA LICENCA OPERACAO", "3"), ("TLFF", "1")}
    lic = by_tax[("TAXA LICENCA OPERACAO", "3")]
    assert lic == {
        "tax_name": "TAXA LICENCA OPERACAO",
        "fiscal_year": 2026,
        "installment": "3",
        "entry_code": "0004471",
        "due_date": "2026-09-10",
        "launched_amount": "520.00",
        "updated_amount": "560.12",
        "charges_amount": "41.38",
        "total": "601.50",
        "days_overdue": 100,
    }
    assert "municipal_status" not in lic  # coluna Situação vazia no portal não vira texto
    assert sum(Decimal(i["total"]) for i in result.items) == Decimal("750.31")  # emolumentos (R$ 3,88) ficam de fora
    assert mock.logins == 1
    assert mock.actions == 0  # nunca clica em "Emitir Guia" nem "Extrato Débito"


def test_todos_os_exercicios_le_todas_as_paginas(pw):
    result, _ = search(pw, gravacao(), job(fiscal_years=None))
    assert result.pages == 2
    assert [i["fiscal_year"] for i in result.items] == [2026, 2026, 2027]
    assert "days_overdue" not in result.items[2]  # campo ausente não vira zero


def test_exercicio_sem_debitos_no_extrato(pw):
    result, _ = search(pw, gravacao(), job(fiscal_years=[2025]))
    assert result.items == [] and result.complete is True and result.message == "Sem débitos no extrato"


def test_extrato_vazio(pw):
    mock = gravacao()
    mock.rows = []
    result, _ = search(pw, mock, job(fiscal_years=None))
    assert result.items == [] and result.complete and result.message == "Sem débitos no extrato"


def test_extrato_vazio_com_aviso_em_ingles(pw):
    mock = gravacao()
    mock.rows = []
    mock.empty_message = "No records found."
    result, _ = search(pw, mock, job(fiscal_years=None))
    assert result.items == [] and result.complete


def test_senha_incorreta_para_na_primeira_tentativa(pw):
    mock = gravacao()
    with pytest.raises(PasswordRejected) as err:
        search(pw, mock, job(), secret="senha-errada")
    assert err.value.step == STEP_LOGIN
    assert mock.logins == 1


def test_aviso_do_portal_que_fala_da_senha_conta_como_senha_recusada(pw):
    mock = gravacao()
    mock.login_error = "A senha informada está errada."
    with pytest.raises(PasswordRejected):
        search(pw, mock, job(), secret="senha-errada")


def test_outro_aviso_na_tela_de_acesso_mostra_o_texto_do_portal(pw):
    mock = gravacao()
    mock.login_error = "Acesso bloqueado temporariamente."
    with pytest.raises(PortalError) as err:
        search(pw, mock, job(), secret="senha-errada")
    assert not isinstance(err.value, PasswordRejected)
    assert "Acesso bloqueado temporariamente." in err.value.message and err.value.step == STEP_LOGIN


def test_verificacao_extra_pede_intervencao(pw):
    mock = gravacao()
    mock.captcha = True
    with pytest.raises(NeedsIntervention):
        search(pw, mock, job())


def test_varias_inscricoes_sem_inscricao_no_cadastro_pede_intervencao(pw):
    mock = gravacao()
    mock.cadastros.append(Cadastro("Empresa", CNPJ, "009999-9", "FILIAL FICTICIA"))
    with pytest.raises(NeedsIntervention) as err:
        search(pw, mock, job())
    assert "mais de um cadastro" in err.value.message and err.value.step == STEP_CADASTRO


def test_varias_inscricoes_com_inscricao_escolhe_a_certa(pw):
    mock = gravacao()
    mock.cadastros.append(Cadastro("Empresa", CNPJ, "009999-9", "FILIAL FICTICIA"))
    result, _ = search(pw, mock, job(registration="0099999"))
    assert result.registration == "0099999"


def test_inscricao_que_nao_existe_no_portal_pede_intervencao(pw):
    with pytest.raises(NeedsIntervention) as err:
        search(pw, gravacao(), job(registration="0077777"))
    assert "0077777" in err.value.message


def test_cnpj_divergente_nos_dados_da_empresa_interrompe(pw):
    mock = gravacao()
    mock.dados_cnpj = "99888777000166"
    with pytest.raises(NeedsIntervention) as err:
        search(pw, mock, job())
    assert "outro CNPJ" in err.value.message


def test_cadastro_unico_selecionado_pelo_portal_tambem_e_conferido(pw):
    mock = gravacao()
    mock.cadastros = [Cadastro("Empresa", CNPJ, "001234-5")]
    result, steps = search(pw, mock, job())
    assert result.registration == "0012345" and len(result.items) == 2 and STEP_CADASTRO in steps


def test_troca_de_empresa_nao_reaproveita_a_sessao(pw):
    mock = gravacao()
    search(pw, mock, job())
    search(pw, mock, job())
    assert mock.logins == 2  # a segunda busca precisou entrar de novo: nada de cookies da anterior


def test_portal_fora_do_ar(pw):
    mock = gravacao()
    mock.down = True
    with pytest.raises(PortalError) as err:
        search(pw, mock, job())
    assert err.value.step == STEP_OPEN and "fora do ar" in err.value.message


def test_endereco_fora_do_portal_oficial_nao_recebe_a_senha(pw):
    fake = "https://outro-endereco.invalid/login"
    mock = gravacao()
    mock.fake_login_url = fake
    contexts = []

    def hook(context):
        mock.install(context)
        contexts.append(context)

    def report(step):
        if step == STEP_LOGIN:  # no meio do acesso, a página vai parar num endereço falso igualzinho
            contexts[0].pages[0].goto(fake)

    with pytest.raises(PortalError) as err:
        run_search(pw, SETTINGS, job(), "senha-ficticia", report, context_hook=hook)
    assert "não é o do portal oficial" in err.value.message
    assert mock.password_posts == 0


def test_cancelamento_no_meio_para_a_busca(pw):
    def report(step: str) -> None:
        if step == STEP_CADASTRO:
            raise Cancelled()

    with pytest.raises(Cancelled):
        search(pw, gravacao(), job(), report=report)
