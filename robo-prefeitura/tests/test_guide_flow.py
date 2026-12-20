"""Etapa 3 (guia) no portal simulado, com dados fictícios. Nenhum teste fala com o portal de verdade."""

from __future__ import annotations

import copy
from dataclasses import replace
from datetime import date
from decimal import Decimal

import pytest
from playwright.sync_api import sync_playwright

from robo.config import Settings
from robo.guide import (
    STEP_CHECK,
    STEP_EMIT,
    STEP_SELECT,
    GuideItem,
    GuideJob,
    check_pdf,
    compare,
    money_br,
    run_guide,
    today_in_teresina,
)
from robo.portal import STEP_CADASTRO, STEP_EXTRATO, STEP_LOGIN, STEP_OPEN, Cancelled, Job, NeedsIntervention, PortalError
from tests.mock_portal import LOGIN, Cadastro, MockPortal, Row, make_pdf

CNPJ = "11222333000181"
SETTINGS = Settings(supabase_url="https://teste.supabase.co", anon_key="chave-publica", portal_login_url=LOGIN, step_timeout_ms=4000)
MONDAY = date(2026, 12, 21)
SATURDAY = date(2026, 12, 19)

LIC_3 = Row("TAXA LICENCA OPERACAO", 2026, "3", "0004471", "10/09/2026", "520,00", "560,12", "41,38", "601,50", "100")
TLFF_1 = Row("TLFF", 2026, "1", "0009102", "10/03/2026", "130,00", "139,40", "9,41", "148,81", "284")
LIC_4 = Row("TAXA LICENCA OPERACAO", 2027, "4", "0004472", "10/01/2027", "520,00", "520,00", "0,00", "520,00", "")


def portal(**kw) -> MockPortal:
    base = dict(
        cnpj=CNPJ,
        cadastros=[Cadastro("Pessoa", CNPJ, "", "FULANO FICTICIO"), Cadastro("Empresa", CNPJ, "001234-5")],
        rows=[LIC_3, TLFF_1, LIC_4],
        page_size=100,
    )
    base.update(kw)
    return MockPortal(**base)


def item(r: Row) -> GuideItem:
    total = Decimal(r.total.replace(".", "").replace(",", "."))
    d, m, y = r.venc.split("/")
    return GuideItem(f"fee-{r.cod}-{r.parcela}", r.tributo, r.exercicio, r.parcela, r.cod, f"{y}-{m}-{d}", str(total))


def guide_job(kind: str = "previa_guia", rows=(LIC_3, LIC_4), confirmed: dict | None = None, registration: str = "0012345") -> GuideJob:
    job = Job(job_id="job-g", company_id="emp-1", cnpj=CNPJ, legal_name="Empresa Fictícia", registration=registration,
              fiscal_years=None, sealed_secret="x")
    return GuideJob(job=job, kind=kind, guide_id="guia-1", items=[item(r) for r in rows], confirmed_preview=confirmed)


@pytest.fixture(scope="module")
def pw():
    with sync_playwright() as p:
        yield p


def run(pw, mock: MockPortal, job: GuideJob, report=None, today: date = MONDAY, wait_ms: int = 8000):
    steps: list[str] = []
    result = run_guide(pw, SETTINGS, job, "senha-ficticia", report or steps.append, context_hook=mock.install, today=today, wait_ms=wait_ms)
    return result, steps


def preview_of(pw, mock: MockPortal, rows=(LIC_3, LIC_4)) -> dict:
    result, _ = run(pw, mock, guide_job("previa_guia", rows))
    assert result.outcome == "previa"
    return result.preview


# ---------------------------------------------------------------- prévia
def test_previa_marca_so_as_linhas_da_guia_e_nao_emite(pw):
    mock = portal()
    result, steps = run(pw, mock, guide_job())
    assert steps == [STEP_OPEN, STEP_LOGIN, STEP_CADASTRO, STEP_EXTRATO, STEP_SELECT]
    assert result.outcome == "previa"
    s = result.preview["summary"]
    assert (s["count"], s["guides"], s["emolument"], s["total"]) == (2, 1, "3.88", "1121.50")
    assert s["includes_emolument"] is False and s["rows_total"] == "1121.50"
    assert [(i["fee_id"], i["total"]) for i in result.preview["items"]] == [("fee-0004471-3", "601.50"), ("fee-0004472-4", "520.00")]
    assert result.preview["registration"] == "0012345"
    assert mock.actions == 0 and mock.emissions == []  # a prévia nunca clica em Emitir Guia nem Extrato Débito


def test_previa_aceita_resumo_que_soma_o_emolumento(pw):
    result, _ = run(pw, portal(total_with_emolument=True), guide_job())
    assert result.preview["summary"]["total"] == "1125.38"
    assert result.preview["summary"]["includes_emolument"] is True


def test_resumo_que_nao_bate_para_sem_emitir(pw):
    mock = portal(summary_offset=1.0)
    with pytest.raises(PortalError, match="não bate"):
        run(pw, mock, guide_job())
    assert mock.actions == 0


def test_taxa_que_sumiu_do_extrato_para_antes_de_emitir(pw):
    mock = portal(rows=[LIC_3, TLFF_1])  # LIC_4 não está mais em aberto
    with pytest.raises(PortalError, match="Não encontrei no extrato") as err:
        run(pw, mock, guide_job("emissao_guia", confirmed={"items": [], "summary": {}}))
    assert "2027" in err.value.message and "parcela 4" in err.value.message
    assert mock.actions == 0


def test_taxa_noutra_pagina_explica_o_limite(pw):
    mock = portal(page_size=1)
    with pytest.raises(PortalError, match="primeira página"):
        run(pw, mock, guide_job(rows=(LIC_4,)))


def test_extrato_que_abre_com_linha_marcada_para(pw):
    mock = portal(preselected=1)
    with pytest.raises(NeedsIntervention, match="já marcados"):
        run(pw, mock, guide_job(rows=(LIC_4,)))
    assert mock.actions == 0


def test_inscricao_diferente_da_guia_para(pw):
    mock = portal()
    with pytest.raises(NeedsIntervention, match="inscrição"):
        run(pw, mock, guide_job(registration="999999"))
    assert mock.actions == 0


# ---------------------------------------------------------------- emissão
def test_emissao_confere_clica_uma_vez_e_guarda_o_pdf(pw):
    confirmed = preview_of(pw, portal())
    mock = portal(emit_mode="download")
    result, steps = run(pw, mock, guide_job("emissao_guia", confirmed=confirmed))
    assert steps[-2:] == [STEP_CHECK, STEP_EMIT]
    assert result.outcome == "emitida"
    assert result.pdf.startswith(b"%PDF-") and result.file_name == "guia_6546021.pdf"
    assert result.checks["ok"] is True and result.checks["cnpj"] and result.checks["inscricao"]
    assert (result.checks["codes_found"], result.checks["codes"]) == (2, 2) and result.checks["total"]
    assert mock.emissions == [["0004471/3", "0004472/4"]]  # um clique, só com os lançamentos da guia
    assert mock.extrato_debito == 0


def test_emissao_com_valores_diferentes_volta_para_previa_sem_clicar(pw):
    confirmed = preview_of(pw, portal())
    old = copy.deepcopy(confirmed)
    old["items"][0]["total"] = "590.00"
    old["summary"]["total"] = "1110.00"
    mock = portal(emit_mode="download")
    result, steps = run(pw, mock, guide_job("emissao_guia", confirmed=old))
    assert result.outcome == "mudou"
    assert any("590,00" in d and "601,50" in d for d in result.differences)
    assert result.preview["summary"]["total"] == "1121.50"  # a prévia nova vai para nova confirmação
    assert STEP_EMIT not in steps and mock.actions == 0


def test_dia_util_vira_pendente_com_a_mensagem_do_portal(pw):
    confirmed = preview_of(pw, portal())
    mock = portal(emit_mode="dia_util")
    result, _ = run(pw, mock, guide_job("emissao_guia", confirmed=confirmed))
    assert result.outcome == "pendente"
    assert "dia útil" in result.message
    assert len(mock.emissions) == 1


def test_fim_de_semana_nem_abre_o_portal(pw):
    mock = portal(emit_mode="download")
    result, steps = run(pw, mock, guide_job("emissao_guia", confirmed={"items": []}), today=SATURDAY)
    assert result.outcome == "pendente" and "sábado" in result.message
    assert steps == [] and mock.logins == 0


def test_previa_no_fim_de_semana_pode(pw):
    result, _ = run(pw, portal(), guide_job(), today=SATURDAY)
    assert result.outcome == "previa"


def test_sem_resposta_depois_do_clique_vira_incerta_sem_segundo_clique(pw):
    confirmed = preview_of(pw, portal())
    mock = portal(emit_mode="nada")
    result, _ = run(pw, mock, guide_job("emissao_guia", confirmed=confirmed), wait_ms=2500)
    assert result.outcome == "incerta" and "Confira no portal" in result.message
    assert len(mock.emissions) == 1


def test_arquivo_que_nao_e_pdf_vira_incerta(pw):
    confirmed = preview_of(pw, portal())
    mock = portal(emit_mode="html")
    result, _ = run(pw, mock, guide_job("emissao_guia", confirmed=confirmed))
    assert result.outcome == "incerta" and result.pdf is None
    assert len(mock.emissions) == 1


def test_pdf_que_chega_depois_de_um_aviso_informativo(pw):
    confirmed = preview_of(pw, portal())
    mock = portal(emit_mode="info_e_download")
    result, _ = run(pw, mock, guide_job("emissao_guia", confirmed=confirmed))
    assert result.outcome == "emitida"


def test_pdf_em_aba_nova(pw):
    confirmed = preview_of(pw, portal())
    mock = portal(emit_mode="popup")
    result, _ = run(pw, mock, guide_job("emissao_guia", confirmed=confirmed))
    assert result.outcome == "emitida" and result.pdf.startswith(b"%PDF-")
    assert result.file_name.endswith(".pdf")


def test_pdf_que_o_robo_nao_consegue_conferir_fica_para_alguem_olhar(pw):
    confirmed = preview_of(pw, portal())
    mock = portal(emit_mode="download", pdf_text="DOCUMENTO SEM OS DADOS DA EMPRESA")
    result, _ = run(pw, mock, guide_job("emissao_guia", confirmed=confirmed))
    assert result.outcome == "emitida"
    assert result.checks["ok"] is False  # o banco guarda como "conferir"


def test_cancelar_antes_do_clique_nao_emite(pw):
    confirmed = preview_of(pw, portal())
    mock = portal(emit_mode="download")

    def report(step: str) -> None:
        if step == STEP_EMIT:
            raise Cancelled()

    with pytest.raises(Cancelled):
        run(pw, mock, guide_job("emissao_guia", confirmed=confirmed), report=report)
    assert mock.emissions == []


# ---------------------------------------------------------------- sem navegador
def test_compare_e_valores():
    base = {"items": [{"fee_id": "a", "tax_name": "TLFF", "fiscal_year": 2026, "total": "148.81"}],
            "summary": {"count": 1, "guides": 1, "total": "148.81", "emolument": "3.88"}}
    assert compare(base, copy.deepcopy(base)) == []
    other = copy.deepcopy(base)
    other["summary"]["emolument"] = "4.10"
    assert compare(base, other) == ["emolumento: de 3,88 para 4,10"]
    assert compare(None, base) == ["não há prévia confirmada"]
    assert money_br("1234.5") == "1.234,50"
    assert today_in_teresina().year >= 2026


def test_check_pdf_olha_so_sim_ou_nao():
    pdf = make_pdf(["CNPJ: 11.222.333/0001-81", "Lancamentos: 0004471", "Total: R$ 605,38"])
    preview = {"items": [{"entry_code": "0004471"}], "summary": {"total": "601.50", "rows_total": "601.50", "emolument": "3.88"}}
    checks = check_pdf(pdf, CNPJ, "0012345", preview)
    assert checks["ok"] is True and checks["cnpj"] and not checks["inscricao"] and checks["total"]
    assert set(checks) >= {"ok", "pages", "readable", "codes_found", "codes", "size"}
    assert all(not isinstance(v, str) for v in checks.values())  # nada do texto do PDF vai para o banco
    assert check_pdf(b"%PDF-1.4 quebrado", CNPJ, "", preview)["ok"] is False


def test_item_da_api():
    it = GuideItem.from_api({"fee_id": "x", "tax_name": "TLFF", "fiscal_year": 2026, "installment": "01", "entry_code": "0009102", "total": 148.8})
    assert it.total == "148.80" and it.label() == "TLFF 2026 parcela 01 cód. 0009102"
    job = GuideJob.from_api({"job_id": "j", "kind": "emissao_guia", "company_id": "c", "cnpj": "11.222.333/0001-81",
                             "municipal_registration": "001234-5", "sealed_secret": "s",
                             "guide": {"guide_id": "g", "items": [{"fee_id": "x", "tax_name": "TLFF"}], "confirmed_preview": {"items": []}}})
    assert job.emission and job.job.cnpj == CNPJ and job.job.registration == "0012345" and job.job.fiscal_years is None
    assert replace(job, kind="previa_guia").emission is False
