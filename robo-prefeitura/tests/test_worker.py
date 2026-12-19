from __future__ import annotations

import logging

from robo.crypto import generate_keypair, seal_for_tests
from robo.portal import STEP_CADASTRO, STEP_IMPORT, STEP_LOGIN, Cancelled, NeedsIntervention, PasswordRejected, SearchResult
from robo.vault import RobotCredentials
from robo.worker import process_job, run


class FakeApi:
    def __init__(self, jobs=None, cancel_at=None):
        self.jobs = list(jobs or [])
        self.steps: list[str] = []
        self.finished: list[tuple] = []
        self.cancel_at = cancel_at

    def hello(self):
        return {"name": "Robô de teste", "tax_names": ["TLFF"]}

    def claim(self):
        return self.jobs.pop(0) if self.jobs else None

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
