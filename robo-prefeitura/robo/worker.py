"""Laço do robô: pega a próxima busca da fila, abre a senha só na hora, busca no portal e entrega o resultado."""

from __future__ import annotations

import logging
import time
from typing import Callable

from . import portal as portal_module
from .api import ApiError, RobotApi
from .crypto import SealError, open_secret
from .logs import forget_secret, register_secret
from .portal import Cancelled, Job, PortalError
from .vault import RobotCredentials

log = logging.getLogger("robo")

SearchFn = Callable[..., portal_module.SearchResult]


def process_job(api: RobotApi, creds: RobotCredentials, data: dict, search: SearchFn) -> str:
    """Processa uma busca. Devolve o resultado entregue ao banco (concluida, falhou, ...)."""
    job = Job.from_api(data)
    current = {"step": portal_module.STEP_OPEN}
    log.info("Buscando: %s", job.legal_name or job.company_id)

    def report(step: str) -> None:
        current["step"] = step
        if api.step(job.job_id, step):
            raise Cancelled()

    secret = None
    try:
        try:
            secret = open_secret(creds.private_key, job.sealed_secret)
        except SealError as exc:
            api.finish(job.job_id, "falhou", str(exc), portal_module.STEP_LOGIN)
            return "falhou"
        register_secret(secret)
        result = search(job=job, secret=secret, report=report)
        report(portal_module.STEP_IMPORT)
        summary = api.finish(
            job.job_id,
            "concluida",
            message=result.message,
            registration=result.registration,
            items=result.items,
            complete=result.complete,
        )
        log.info("  ✓ %s lançamento(s) lido(s) em %s página(s): %s", len(result.items), result.pages, summary)
        return "concluida"
    except Cancelled:
        log.info("  · cancelada a pedido")
        api.finish(job.job_id, "cancelada")
        return "cancelada"
    except PortalError as exc:
        log.warning("  ✗ %s (%s)", exc.message, exc.step or current["step"])
        api.finish(job.job_id, exc.outcome, exc.message, exc.step or current["step"])
        return exc.outcome
    except ApiError:
        raise
    except Exception:  # noqa: BLE001 - qualquer erro inesperado vira falha da empresa; o lote continua
        log.exception("  ✗ erro inesperado")
        api.finish(job.job_id, "falhou", "Erro inesperado no robô. Veja o log no computador do robô.", current["step"])
        return "falhou"
    finally:
        forget_secret(secret)
        secret = None


def run(api: RobotApi, creds: RobotCredentials, search: SearchFn, poll_seconds: float, once: bool = False, stop: Callable[[], bool] = lambda: False) -> int:
    """Roda até ser fechado (ou, com once, até esvaziar a fila). Devolve o código de saída."""
    hello = api.hello()
    log.info("Robô '%s' ligado. Esperando buscas pedidas no sistema (Taxas → Buscar na Prefeitura).", hello.get("name"))
    last_hello = time.monotonic()
    backoff = poll_seconds
    while not stop():
        try:
            data = api.claim()
            backoff = poll_seconds
        except ApiError as exc:
            if exc.unauthorized:
                log.error("Este robô foi desativado no sistema. Ative de novo com um código novo.")
                return 2
            log.warning("Sem conexão com o sistema (%s). Tentando de novo em %ss.", exc, int(backoff))
            time.sleep(backoff)
            backoff = min(backoff * 2, 300)
            continue
        if data:
            try:
                process_job(api, creds, data, search)
            except ApiError as exc:
                log.warning("Não consegui entregar o resultado (%s). A busca aparecerá como falha.", exc)
            continue
        if once:
            return 0
        if time.monotonic() - last_hello > 60:
            try:
                api.hello()
            except ApiError:
                pass
            last_hello = time.monotonic()
        time.sleep(poll_seconds)
    return 0
