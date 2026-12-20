"""Extrato oficial ("Extrato Débito") no portal simulado, com dados fictícios. Nenhum teste fala com o portal de verdade."""

from __future__ import annotations

import pytest
from playwright.sync_api import sync_playwright

from robo.config import Settings
from robo.portal import STEP_CADASTRO, STEP_EXTRATO, STEP_LOGIN, STEP_OPEN, Cancelled, Job, NeedsIntervention
from robo.statement import STEP_READ_DEBTS, STEP_STATEMENT, StatementJob, check_statement_pdf, run_statement, safe_statement_name
from tests.mock_portal import LOGIN, Cadastro, MockPortal, Row, make_pdf

CNPJ = "11222333000181"
SETTINGS = Settings(supabase_url="https://teste.supabase.co", anon_key="chave-publica", portal_login_url=LOGIN, step_timeout_ms=4000)

LIC_3 = Row("TAXA LICENCA OPERACAO", 2026, "3", "0004471", "10/09/2026", "520,00", "560,12", "41,38", "601,50", "100")
TLFF_1 = Row("TLFF", 2026, "1", "0009102", "10/03/2026", "130,00", "139,40", "9,41", "148,81", "284")


def portal(**kw) -> MockPortal:
    base = dict(
        cnpj=CNPJ,
        cadastros=[Cadastro("Pessoa", CNPJ, "", "FULANO FICTICIO"), Cadastro("Empresa", CNPJ, "001234-5")],
        rows=[LIC_3, TLFF_1],
        page_size=100,
        statement_mode="download",
    )
    base.update(kw)
    return MockPortal(**base)


def statement_job(registration: str = "0012345") -> StatementJob:
    return StatementJob.from_api(
        {
            "job_id": "job-e",
            "company_id": "emp-1",
            "cnpj": CNPJ,
            "legal_name": "Empresa Fictícia",
            "municipal_registration": registration,
            "fiscal_years": [2026],
            "sealed_secret": "x",
            "statement_id": "ext-1",
        }
    )


@pytest.fixture(scope="module")
def pw():
    with sync_playwright() as p:
        yield p


def run(pw, mock: MockPortal, job: StatementJob | None = None, report=None, wait_ms: int = 6000):
    steps: list[str] = []
    result = run_statement(pw, SETTINGS, job or statement_job(), "senha-ficticia", report or steps.append, context_hook=mock.install, wait_ms=wait_ms)
    return result, steps


def test_extrato_clica_uma_vez_sem_marcar_nada_e_guarda_o_pdf(pw):
    mock = portal()
    result, steps = run(pw, mock)
    assert steps == [STEP_OPEN, STEP_LOGIN, STEP_CADASTRO, STEP_EXTRATO, STEP_READ_DEBTS, STEP_STATEMENT]
    assert result.outcome == "emitido"
    assert result.pdf.startswith(b"%PDF-") and result.file_name == "extratoDebito.pdf"
    assert result.checks["ok"] is True and result.checks["cnpj"] and result.checks["inscricao"]
    assert mock.extrato_debito == 1 and mock.emissions == []  # nunca "Emitir Guia"
    # A lista da tela vai junto, para o sistema atualizar as taxas (o que sumiu = talvez pago).
    assert result.registration == "0012345" and result.complete is True
    assert sorted((i["entry_code"], i["total"]) for i in result.items) == [("0004471", "601.50"), ("0009102", "148.81")]


def test_extrato_le_todas_as_paginas_e_clica_uma_vez(pw):
    mock = portal(page_size=1)
    result, _ = run(pw, mock)
    assert result.outcome == "emitido" and result.complete is True and len(result.items) == 2
    assert mock.extrato_debito == 1


def test_extrato_sem_debitos_manda_lista_vazia_completa(pw):
    result, _ = run(pw, portal(rows=[]))
    assert result.outcome == "emitido" and result.items == [] and result.complete is True


def test_falha_do_portal_ainda_leva_a_lista_lida(pw):
    result, _ = run(pw, portal(statement_mode="toast"))
    assert result.outcome == "falhou" and len(result.items) == 2


def test_extrato_ignora_o_filtro_de_exercicio_da_tarefa():
    assert statement_job().job.fiscal_years is None


def test_extrato_aberto_no_navegador_tambem_e_guardado(pw):
    result, _ = run(pw, portal(statement_mode="inline"))
    assert result.outcome == "emitido" and result.pdf.startswith(b"%PDF-")
    assert result.file_name.startswith("extrato-prefeitura-0012345-")


def test_aviso_de_erro_do_portal_vira_falha_com_a_mensagem(pw):
    mock = portal(statement_mode="toast")
    result, _ = run(pw, mock)
    assert result.outcome == "falhou" and "Não foi possível gerar o extrato" in result.message
    assert result.pdf is None and mock.extrato_debito == 1


def test_arquivo_que_nao_e_pdf_vira_falha(pw):
    result, _ = run(pw, portal(statement_mode="html"))
    assert result.outcome == "falhou" and "não é PDF" in result.message


def test_sem_resposta_vira_falha_sem_segundo_clique(pw):
    mock = portal(statement_mode="nada")
    result, _ = run(pw, mock, wait_ms=1500)
    assert result.outcome == "falhou" and "a tempo" in result.message
    assert mock.extrato_debito == 1


def test_pdf_que_nao_mostra_a_empresa_fica_para_conferir(pw):
    result, _ = run(pw, portal(statement_text="EXTRATO DE DEBITOS\nSEM IDENTIFICACAO DO CONTRIBUINTE NESTE TESTE"))
    assert result.outcome == "emitido" and result.checks["ok"] is False


def test_extrato_que_abre_com_linha_marcada_para_sem_clicar(pw):
    mock = portal(preselected=1)
    with pytest.raises(NeedsIntervention, match="marcados"):
        run(pw, mock)
    assert mock.extrato_debito == 0


def test_inscricao_diferente_para_sem_clicar(pw):
    mock = portal()
    with pytest.raises(NeedsIntervention, match="inscrição"):
        run(pw, mock, statement_job(registration="999999"))
    assert mock.extrato_debito == 0


def test_cancelar_antes_do_clique_nao_clica(pw):
    mock = portal()

    def report(step: str) -> None:
        if step == STEP_STATEMENT:
            raise Cancelled()

    with pytest.raises(Cancelled):
        run(pw, mock, report=report)
    assert mock.extrato_debito == 0


def test_conferencia_do_pdf_sem_guardar_texto():
    pdf = make_pdf(["EXTRATO", "CNPJ: 11.222.333/0001-81", "Inscricao: 001234-5"])
    checks = check_statement_pdf(pdf, CNPJ, "0012345")
    assert checks["ok"] and checks["cnpj"] and checks["inscricao"]
    assert set(checks) == {"ok", "pages", "readable", "cnpj", "inscricao", "size"}
    assert check_statement_pdf(b"%PDF-quebrado", CNPJ, "0012345")["ok"] is False
    assert safe_statement_name("extrato débito (1).pdf", "0012345") == "extrato_debito_1_.pdf"


def test_job_sem_inscricao_usa_o_cadastro_unico():
    job = Job.from_api({"job_id": "j", "company_id": "c", "cnpj": CNPJ, "municipal_registration": "", "sealed_secret": "x"})
    assert job.registration == ""
