"""Laço do robô: pega a próxima tarefa da fila (busca, prévia ou emissão da guia, extrato oficial), abre a senha só
na hora, faz a tarefa no portal e entrega o resultado."""

from __future__ import annotations

import base64
import logging
import time
from typing import Callable

from . import portal as portal_module
from . import guide as guide_module
from . import statement as statement_module
from .api import ApiError, RobotApi
from .chaves import KeyKeeper, SaveKey
from .crypto import SealError, open_secret
from .logs import forget_secret, register_secret
from .portal import Cancelled, Job, PortalError
from .vault import RobotCredentials

log = logging.getLogger("robo")

SearchFn = Callable[..., portal_module.SearchResult]
GuideFn = Callable[..., guide_module.GuideResult]
StatementFn = Callable[..., statement_module.StatementResult]


def process_job(
    api: RobotApi,
    creds: RobotCredentials,
    data: dict,
    search: SearchFn,
    guide: GuideFn | None = None,
    statement: StatementFn | None = None,
) -> str:
    """Processa uma tarefa. Devolve o resultado entregue ao banco (concluida, falhou, previa, emitida, emitido, ...)."""
    kind = data.get("kind") or "consulta"
    if kind == "extrato":
        return process_statement_job(api, creds, data, statement)
    if kind != "consulta":
        return process_guide_job(api, creds, data, guide)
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
            secret = open_secret(creds.password_key, job.sealed_secret)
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


def _finish_guide(api: RobotApi, job_id: str, outcome: str, **kw) -> None:
    """Entrega o resultado da guia. Uma guia emitida não pode se perder por uma falha de rede: tenta mais vezes."""
    tries = 4 if outcome == "emitida" else 1
    for attempt in range(1, tries + 1):
        try:
            api.finish_guide(job_id, outcome, **kw)
            return
        except ApiError as exc:
            if exc.status is not None or attempt == tries:
                raise
            time.sleep(5 * attempt)


def process_guide_job(api: RobotApi, creds: RobotCredentials, data: dict, guide: GuideFn | None) -> str:
    """Prévia ou emissão de uma guia. Depois do clique em "Emitir Guia", o fluxo nunca levanta erro: devolve
    "incerta" (ver guide.emit). Por isso um erro aqui quer dizer que nada foi emitido."""
    job_id = data["job_id"]
    current = {"step": portal_module.STEP_OPEN}

    def report(step: str) -> None:
        current["step"] = step
        if api.step(job_id, step):
            raise Cancelled()

    secret = None
    try:
        gjob = guide_module.GuideJob.from_api(data)
        log.info("%s: %s (%s taxa(s))", "Emitindo guia" if gjob.emission else "Prévia da guia", gjob.job.legal_name or gjob.job.company_id, len(gjob.items))
        if guide is None:
            _finish_guide(api, job_id, "falhou", message="Este robô ainda não sabe fazer guias: atualize o robô.", failed_step=current["step"])
            return "falhou"
        try:
            secret = open_secret(creds.password_key, gjob.job.sealed_secret)
        except SealError as exc:
            _finish_guide(api, job_id, "falhou", message=str(exc), failed_step=portal_module.STEP_LOGIN)
            return "falhou"
        register_secret(secret)
        result = guide(job=gjob, secret=secret, report=report)
        if result.outcome == "emitida":
            try:
                api.step(job_id, guide_module.STEP_SAVE)  # a guia já saiu: um "Cancelar" agora não vale
            except ApiError:
                pass
        _finish_guide(
            api,
            job_id,
            result.outcome,
            message=result.message,
            failed_step=result.failed_step,
            preview=result.preview,
            pdf_base64=base64.b64encode(result.pdf).decode("ascii") if result.pdf else None,
            file_name=result.file_name,
            checks=result.checks,
        )
        if result.outcome == "emitida":
            log.info("  ✓ guia emitida (%s KB, conferida: %s)", len(result.pdf or b"") // 1024, "sim" if (result.checks or {}).get("ok") else "não")
        else:
            log.info("  · %s%s", result.outcome, f": {result.message}" if result.message else "")
        return result.outcome
    except Cancelled:
        log.info("  · cancelada a pedido")
        _finish_guide(api, job_id, "cancelada")
        return "cancelada"
    except PortalError as exc:
        log.warning("  ✗ %s (%s)", exc.message, exc.step or current["step"])
        _finish_guide(api, job_id, exc.outcome, message=exc.message, failed_step=exc.step or current["step"])
        return exc.outcome
    except ApiError:
        raise
    except Exception:  # noqa: BLE001 - antes do clique: nada foi emitido
        log.exception("  ✗ erro inesperado")
        _finish_guide(api, job_id, "falhou", message="Erro inesperado no robô. Veja o log no computador do robô.", failed_step=current["step"])
        return "falhou"
    finally:
        forget_secret(secret)
        secret = None


def _finish_statement(api: RobotApi, job_id: str, outcome: str, **kw) -> None:
    """Entrega o resultado do extrato. Um PDF recebido não se perde por uma falha de rede: tenta mais vezes."""
    tries = 4 if outcome == "emitido" else 1
    for attempt in range(1, tries + 1):
        try:
            api.finish_statement(job_id, outcome, **kw)
            return
        except ApiError as exc:
            if exc.status is not None or attempt == tries:
                raise
            time.sleep(5 * attempt)


def process_statement_job(api: RobotApi, creds: RobotCredentials, data: dict, statement: StatementFn | None) -> str:
    """Extrato oficial (botão "Extrato Débito"). Não emite guia nem muda nada no portal: em caso de dúvida, falha e a
    pessoa pede de novo."""
    job_id = data["job_id"]
    current = {"step": portal_module.STEP_OPEN}

    def report(step: str) -> None:
        current["step"] = step
        if api.step(job_id, step):
            raise Cancelled()

    secret = None
    try:
        sjob = statement_module.StatementJob.from_api(data)
        log.info("Extrato da Prefeitura: %s", sjob.job.legal_name or sjob.job.company_id)
        if statement is None:
            _finish_statement(api, job_id, "falhou", message="Este robô ainda não sabe emitir o extrato: atualize o robô.", failed_step=current["step"])
            return "falhou"
        try:
            secret = open_secret(creds.password_key, sjob.job.sealed_secret)
        except SealError as exc:
            _finish_statement(api, job_id, "falhou", message=str(exc), failed_step=portal_module.STEP_LOGIN)
            return "falhou"
        register_secret(secret)
        result = statement(job=sjob, secret=secret, report=report)
        if result.outcome == "emitido":
            try:
                api.step(job_id, statement_module.STEP_SAVE_STATEMENT)  # o PDF já chegou: um "Cancelar" agora não vale
            except ApiError:
                pass
        _finish_statement(
            api,
            job_id,
            result.outcome,
            message=result.message,
            failed_step=result.failed_step,
            pdf_base64=base64.b64encode(result.pdf).decode("ascii") if result.pdf else None,
            file_name=result.file_name,
            checks=result.checks,
            registration=result.registration,
            items=result.items,
            complete=result.complete,
        )
        if result.outcome != "emitido":
            log.info("  · %s%s", result.outcome, f": {result.message}" if result.message else "")
        return result.outcome
    except Cancelled:
        log.info("  · cancelada a pedido")
        _finish_statement(api, job_id, "cancelada")
        return "cancelada"
    except PortalError as exc:
        log.warning("  ✗ %s (%s)", exc.message, exc.step or current["step"])
        _finish_statement(api, job_id, exc.outcome, message=exc.message, failed_step=exc.step or current["step"])
        return exc.outcome
    except ApiError:
        raise
    except Exception:  # noqa: BLE001
        log.exception("  ✗ erro inesperado")
        _finish_statement(api, job_id, "falhou", message="Erro inesperado no robô. Veja o log no computador do robô.", failed_step=current["step"])
        return "falhou"
    finally:
        forget_secret(secret)
        secret = None


def run(
    api: RobotApi,
    creds: RobotCredentials,
    search: SearchFn,
    poll_seconds: float,
    once: bool = False,
    stop: Callable[[], bool] = lambda: False,
    guide: GuideFn | None = None,
    statement: StatementFn | None = None,
    status: Callable[[str], None] = lambda _s: None,
    sleep: Callable[[float], None] = time.sleep,
    save_key: SaveKey = lambda _k: None,
) -> int:
    """Roda até ser fechado (ou, com once, até esvaziar a fila). Devolve o código de saída.

    status recebe "esperando", "aguardando_chave", "trabalhando", "sem_conexao" ou "desativado" (para o ícone ao
    lado do relógio); sleep pode ser interrompido por quem liga o robô, para desligar sem esperar a próxima consulta
    à fila; save_key guarda a cópia da chave das senhas recebida de outro computador."""
    hello = api.hello()
    keys = KeyKeeper(api, creds, save_key)
    ready = keys.sync(hello)
    idle = "esperando" if ready else "aguardando_chave"
    status(idle)
    log.info("Robô '%s' ligado. Esperando buscas, guias e extratos pedidos no sistema (tela Taxas).", hello.get("name"))
    kinds: tuple[str, ...] = ("consulta",)
    if guide is not None:
        kinds += ("previa_guia", "emissao_guia")
    if statement is not None:
        kinds += ("extrato",)
    last_hello = time.monotonic()
    backoff = poll_seconds
    while not stop():
        try:
            data = api.claim(kinds)
            backoff = poll_seconds
        except ApiError as exc:
            if exc.unauthorized:
                status("desativado")
                log.error("Este robô foi desativado no sistema. Ative de novo com um código novo.")
                return 2
            status("sem_conexao")
            log.warning("Sem conexão com o sistema (%s). Tentando de novo em %ss.", exc, int(backoff))
            sleep(backoff)
            backoff = min(backoff * 2, 300)
            continue
        if data:
            status("trabalhando")
            try:
                process_job(api, creds, data, search, guide, statement)
            except ApiError as exc:
                log.warning("Não consegui entregar o resultado (%s). A tarefa aparecerá como falha.", exc)
            continue
        status(idle)
        if once:
            return 0
        # A cada minuto (ou a cada volta, enquanto espera a chave das senhas): "estou ligado" e a chave.
        if not ready or time.monotonic() - last_hello > 60:
            try:
                ready = keys.sync(api.hello())
            except ApiError as exc:
                if exc.unauthorized:
                    continue  # a próxima consulta à fila trata (desativado)
            idle = "esperando" if ready else "aguardando_chave"
            status(idle)
            last_hello = time.monotonic()
        sleep(poll_seconds)
    return 0
