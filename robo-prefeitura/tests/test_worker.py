from __future__ import annotations

import base64
import logging

import robo.worker as worker_module
from robo.api import ApiError
from robo.crypto import generate_keypair, seal_for_tests
from robo.portal import STEP_CADASTRO, STEP_IMPORT, STEP_LOGIN, Cancelled, NeedsIntervention, PasswordRejected, SearchResult
from robo.guide import STEP_EMIT, STEP_SAVE, GuideResult
from robo.statement import STEP_SAVE_STATEMENT, STEP_STATEMENT, StatementResult
from robo.portal import STEP_EXTRATO, PortalError
from robo.vault import RobotCredentials
from robo.worker import process_job, run


class FakeApi:
    def __init__(self, jobs=None, cancel_at=None):
        self.jobs = list(jobs or [])
        self.steps: list[str] = []
        self.finished: list[tuple] = []
        self.cancel_at = cancel_at
        self.kinds: list[tuple] = []
        self.guides: list[dict] = []
        self.guide_failures = 0
        self.statements: list[dict] = []
        self.statement_failures = 0

    def hello(self):
        return {"name": "Robô de teste", "tax_names": ["TLFF"]}

    def claim(self, kinds=("consulta", "previa_guia", "emissao_guia")):
        self.kinds.append(tuple(kinds))
        return self.jobs.pop(0) if self.jobs else None

    def finish_guide(self, job_id, outcome, message=None, failed_step=None, preview=None, pdf_base64=None, file_name=None, checks=None):
        if self.guide_failures:
            self.guide_failures -= 1
            raise ApiError("sem rede")
        self.guides.append({"outcome": outcome, "message": message, "failed_step": failed_step, "preview": preview,
                            "pdf_base64": pdf_base64, "file_name": file_name, "checks": checks})
        return {}

    def finish_statement(self, job_id, outcome, message=None, failed_step=None, pdf_base64=None, file_name=None, checks=None,
                         registration=None, items=None, complete=None):
        if self.statement_failures:
            self.statement_failures -= 1
            raise ApiError("sem rede")
        self.statements.append({"outcome": outcome, "message": message, "failed_step": failed_step,
                                "pdf_base64": pdf_base64, "file_name": file_name, "checks": checks,
                                "registration": registration, "items": items, "complete": complete})
        return {}

    def step(self, job_id, step):
        self.steps.append(step)
        return step == self.cancel_at

    def finish(self, job_id, outcome, message=None, failed_step=None, registration=None, items=None, complete=None):
        self.finished.append((outcome, message, failed_step, registration, items, complete))
        return {"incluidas": len(items or [])}


KEY, JWK = generate_keypair()
CREDS = RobotCredentials(robot_id="r", name="Robô de teste", token="t", private_key=KEY)
SECRET = "senha-ficticia-123"


def job_data(sealed=None):
    return {"job_id": "j1", "company_id": "c1", "cnpj": "11222333000181", "legal_name": "Empresa Fictícia",
            "municipal_registration": "", "fiscal_years": [2026], "sealed_secret": sealed or seal_for_tests(JWK, SECRET)}


def test_busca_certa_entrega_as_taxas_e_a_senha_nao_vai_para_o_log(caplog):
    seen = {}

    def search(job, secret, report):
        seen["secret"] = secret
        logging.getLogger("robo").info("conferindo %s", secret)  # mesmo se alguém logar a senha por engano
        return SearchResult(registration="0012345", items=[{"tax_name": "TLFF"}], complete=True)

    api = FakeApi()
    from robo.logs import RedactingFormatter

    caplog.handler.setFormatter(RedactingFormatter("%(message)s"))
    with caplog.at_level(logging.INFO, logger="robo"):
        assert process_job(api, CREDS, job_data(), search) == "concluida"
    assert seen["secret"] == SECRET
    assert api.steps[-1] == STEP_IMPORT
    assert api.finished == [("concluida", None, None, "0012345", [{"tax_name": "TLFF"}], True)]
    assert SECRET not in caplog.text


def test_senha_recusada_e_intervencao_viram_o_resultado_certo():
    def refused(job, secret, report):
        raise PasswordRejected("A Prefeitura recusou a senha.", STEP_LOGIN)

    def ambiguous(job, secret, report):
        raise NeedsIntervention("mais de um cadastro", STEP_CADASTRO)

    api = FakeApi()
    assert process_job(api, CREDS, job_data(), refused) == "senha_recusada"
    assert process_job(api, CREDS, job_data(), ambiguous) == "intervencao"
    assert [f[0] for f in api.finished] == ["senha_recusada", "intervencao"]
    assert api.finished[1][2] == STEP_CADASTRO


def test_cancelamento_pedido_no_sistema():
    def search(job, secret, report):
        report(STEP_CADASTRO)
        raise AssertionError("não devia continuar")

    api = FakeApi(cancel_at=STEP_CADASTRO)
    assert process_job(api, CREDS, job_data(), search) == "cancelada"
    assert api.finished[0][0] == "cancelada"


def test_senha_que_nao_abre_falha_sem_abrir_o_portal():
    other_key, other_jwk = generate_keypair()
    called = []
    api = FakeApi()
    assert process_job(api, CREDS, job_data(seal_for_tests(other_jwk, SECRET)), lambda **kw: called.append(1)) == "falhou"
    assert not called and "Configure a senha" in api.finished[0][1]


def test_erro_inesperado_numa_empresa_nao_para_o_lote():
    calls = []

    def search(job, secret, report):
        calls.append(job.job_id)
        if len(calls) == 1:
            raise RuntimeError("quebrou")
        return SearchResult(registration="", items=[], complete=True, message="Sem débitos no extrato")

    api = FakeApi(jobs=[job_data(), job_data()])
    assert run(api, CREDS, search, poll_seconds=0, once=True) == 0
    assert [f[0] for f in api.finished] == ["falhou", "concluida"]


def guide_data(kind="previa_guia", sealed=None):
    return {**job_data(sealed), "job_id": "jg", "kind": kind, "fiscal_years": None, "municipal_registration": "001234-5",
            "guide": {"guide_id": "g1", "items": [{"fee_id": "f1", "tax_name": "TLFF", "fiscal_year": 2026, "installment": "1",
                                                   "entry_code": "0009102", "total": "148.81"}],
                      "confirmed_preview": {"items": [], "summary": {}} if kind == "emissao_guia" else None}}


PREVIEW = {"items": [{"fee_id": "f1", "total": "148.81"}], "summary": {"count": 1, "total": "148.81", "emolument": "3.88"}}


def test_previa_da_guia_vai_para_o_banco():
    seen = {}

    def guide(job, secret, report):
        seen["job"] = job
        assert secret == SECRET
        return GuideResult("previa", preview=PREVIEW)

    api = FakeApi()
    assert process_job(api, CREDS, guide_data(), search=None, guide=guide) == "previa"
    assert seen["job"].job.registration == "0012345" and seen["job"].items[0].entry_code == "0009102"
    assert api.guides == [{"outcome": "previa", "message": None, "failed_step": None, "preview": PREVIEW,
                           "pdf_base64": None, "file_name": None, "checks": None}]
    assert api.finished == []  # tarefa de guia nunca vira importação de extrato


def test_guia_emitida_entrega_o_pdf_mesmo_com_cancelar_pedido_depois_do_clique():
    pdf = b"%PDF-1.4 teste"

    def guide(job, secret, report):
        report(STEP_EMIT)
        return GuideResult("emitida", preview=PREVIEW, pdf=pdf, file_name="guia.pdf", checks={"ok": True})

    api = FakeApi(cancel_at=STEP_SAVE)  # pedir para cancelar depois que a guia saiu não desfaz a guia
    assert process_job(api, CREDS, guide_data("emissao_guia"), search=None, guide=guide) == "emitida"
    assert api.steps == [STEP_EMIT, STEP_SAVE]
    assert base64.b64decode(api.guides[0]["pdf_base64"]) == pdf and api.guides[0]["checks"] == {"ok": True}


def test_guia_emitida_tenta_de_novo_se_a_rede_cair(monkeypatch):
    monkeypatch.setattr(worker_module.time, "sleep", lambda s: None)
    api = FakeApi()
    api.guide_failures = 2
    result = GuideResult("emitida", pdf=b"%PDF-1.4", file_name="g.pdf", checks={"ok": True})
    assert process_job(api, CREDS, guide_data("emissao_guia"), search=None, guide=lambda **kw: result) == "emitida"
    assert [g["outcome"] for g in api.guides] == ["emitida"]


def test_erro_antes_do_clique_e_cancelamento_na_guia():
    def broken(job, secret, report):
        raise PortalError("Não encontrei no extrato", STEP_EXTRATO)

    def cancel(job, secret, report):
        report(STEP_EMIT)
        raise AssertionError("não devia continuar")

    api = FakeApi(cancel_at=STEP_EMIT)
    assert process_job(api, CREDS, guide_data(), search=None, guide=broken) == "falhou"
    assert process_job(api, CREDS, guide_data("emissao_guia"), search=None, guide=cancel) == "cancelada"
    assert [(g["outcome"], g["failed_step"]) for g in api.guides] == [("falhou", STEP_EXTRATO), ("cancelada", None)]


def test_robo_sem_a_guia_nao_pega_tarefa_de_guia():
    api = FakeApi()
    assert run(api, CREDS, search=lambda **kw: None, poll_seconds=0, once=True) == 0
    assert api.kinds == [("consulta",)]
    api = FakeApi()
    assert run(api, CREDS, search=lambda **kw: None, poll_seconds=0, once=True, guide=lambda **kw: None) == 0
    assert api.kinds == [("consulta", "previa_guia", "emissao_guia")]
    api = FakeApi()
    assert process_job(api, CREDS, guide_data(), search=None, guide=None) == "falhou"
    assert "atualize o robô" in api.guides[0]["message"]


def statement_data():
    return {**job_data(), "job_id": "je", "kind": "extrato", "municipal_registration": "0012345", "statement_id": "ext-1"}


def test_extrato_entrega_o_pdf_mesmo_com_cancelar_pedido_depois_de_chegar(monkeypatch):
    monkeypatch.setattr(worker_module.time, "sleep", lambda s: None)
    pdf = b"%PDF-1.4 extrato"
    seen = {}

    def statement(job, secret, report):
        seen["job"] = job
        assert secret == SECRET
        report(STEP_STATEMENT)
        return StatementResult("emitido", pdf=pdf, file_name="extrato.pdf", checks={"ok": True},
                               registration="0012345", items=[{"entry_code": "0004471"}], complete=True)

    api = FakeApi(cancel_at=STEP_SAVE_STATEMENT)
    api.statement_failures = 1  # a rede caiu na primeira entrega: tenta de novo
    assert process_job(api, CREDS, statement_data(), search=None, statement=statement) == "emitido"
    assert seen["job"].statement_id == "ext-1" and seen["job"].job.fiscal_years is None
    assert api.steps == [STEP_STATEMENT, STEP_SAVE_STATEMENT]
    assert base64.b64decode(api.statements[0]["pdf_base64"]) == pdf and api.statements[0]["file_name"] == "extrato.pdf"
    s = api.statements[0]
    assert (s["registration"], s["items"], s["complete"]) == ("0012345", [{"entry_code": "0004471"}], True)
    assert api.finished == [] and api.guides == []  # extrato nunca vira busca nem guia


def test_extrato_com_erro_cancelamento_ou_robo_antigo():
    def broken(job, secret, report):
        raise NeedsIntervention("mais de um cadastro", STEP_CADASTRO)

    def cancel(job, secret, report):
        report(STEP_STATEMENT)
        raise AssertionError("não devia continuar")

    api = FakeApi(cancel_at=STEP_STATEMENT)
    assert process_job(api, CREDS, statement_data(), search=None, statement=broken) == "intervencao"
    assert process_job(api, CREDS, statement_data(), search=None, statement=cancel) == "cancelada"
    assert process_job(api, CREDS, statement_data(), search=None, statement=None) == "falhou"
    assert [(s["outcome"], s["failed_step"]) for s in api.statements[:2]] == [("intervencao", STEP_CADASTRO), ("cancelada", None)]
    assert "atualize o robô" in api.statements[2]["message"]


def test_robo_com_o_extrato_pede_tarefas_de_extrato():
    api = FakeApi()
    assert run(api, CREDS, search=lambda **kw: None, poll_seconds=0, once=True, guide=lambda **kw: None, statement=lambda **kw: None) == 0
    assert api.kinds == [("consulta", "previa_guia", "emissao_guia", "extrato")]
