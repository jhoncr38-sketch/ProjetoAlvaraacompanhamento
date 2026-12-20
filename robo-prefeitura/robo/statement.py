"""Extrato oficial da Prefeitura: o PDF do botão "Extrato Débito" do Portal THE 4.

Numa sessão nova e anônima (como a busca): entra com a senha da empresa, confere o cadastro, abre "Extrato/Guia",
confere o CNPJ no cabeçalho, lê a lista de débitos da tela (a mesma leitura da busca, para o sistema atualizar as
taxas) e clica UMA vez em "Extrato Débito", sem marcar nenhuma linha. O PDF que o portal devolver vai para o
sistema. O extrato só mostra os débitos: não emite guia, não paga e não muda nada no portal.
"""

from __future__ import annotations

import io
import logging
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Callable

from playwright.sync_api import Error as PwError
from playwright.sync_api import Locator, Playwright

from . import parse
from .config import Settings
from .guide import ERROR_GRACE_MS, PdfCatcher, today_in_teresina
from .portal import Job, NeedsIntervention, Portal, PortalError, run_flow

log = logging.getLogger("robo")

STEP_READ_DEBTS = "Conferindo as taxas do extrato"
STEP_STATEMENT = "Emitindo o extrato (Extrato Débito)"
STEP_SAVE_STATEMENT = "Guardando o PDF do extrato"

PDF_WAIT_MS = 90_000

_REFUSAL_CSS = (
    ".ui-messages-error, .ui-message-error, .ui-growl-message-error, .alert-danger, "
    "#toast-container .toast-error, #toast-container .toast-warning"
)
_ROW_SELECTED_JS = """
() => [...document.querySelectorAll('tr')].some((tr) => tr.getAttribute('aria-selected') === 'true'
  || tr.classList.contains('ui-state-highlight') || !!tr.querySelector('input[type=checkbox]:checked'))
"""


@dataclass
class StatementJob:
    job: Job
    statement_id: str | None

    @classmethod
    def from_api(cls, data: dict) -> "StatementJob":
        # O extrato sai com todos os débitos: nada de filtrar exercício.
        return cls(job=Job.from_api({**data, "fiscal_years": None}), statement_id=data.get("statement_id"))


@dataclass
class StatementResult:
    outcome: str  # emitido | falhou
    message: str | None = None
    pdf: bytes | None = None
    file_name: str | None = None
    checks: dict | None = None
    failed_step: str | None = None
    # Lista de débitos lida na tela antes do clique (None = não deu para ler: só o PDF vai para o sistema).
    registration: str | None = None
    items: list[dict] | None = None
    complete: bool | None = None


def statement_button(portal: Portal) -> Locator:
    """O botão "Extrato Débito": exatamente um visível, com esse nome (nunca "Emitir Guia")."""
    names = portal.s["extrato"]["extrato_debito"]
    found: list[Locator] = []
    for name in names:
        for role in ("button", "link"):
            loc = portal.page.get_by_role(role, name=name, exact=True)  # type: ignore[arg-type]
            for i in range(min(loc.count(), 5)):
                if loc.nth(i).is_visible():
                    found.append(loc.nth(i))
    if len(found) != 1:
        portal.fail(f'esperava um único botão "{names[0]}" visível no extrato e achei {len(found)}.', NeedsIntervention)
    return found[0]


def safe_statement_name(name: str, registration: str) -> str:
    base = re.sub(r"[^\w.\-]+", "_", parse.strip_accents(name or "")).strip("._")
    if not base.lower().endswith(".pdf") or len(base) < 5:
        base = f"extrato-prefeitura-{registration or 'empresa'}-{today_in_teresina().isoformat()}.pdf"
    return base[:120]


def check_statement_pdf(data: bytes, cnpj: str, registration: str) -> dict:
    """Confere o PDF sem guardar o texto: só sim/não. ok = o documento é desta empresa (CNPJ ou inscrição)."""
    checks: dict = {"ok": False, "pages": 0, "readable": False, "cnpj": False, "inscricao": False, "size": len(data)}
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        checks["pages"] = len(reader.pages)
        text = "\n".join((pg.extract_text() or "") for pg in list(reader.pages)[:10])
    except Exception:  # noqa: BLE001 - PDF que não abre: fica para alguém conferir
        checks["error"] = "o PDF não abriu para leitura"
        return checks
    flat = parse.only_alnum(text)
    checks["readable"] = len(flat) >= 20
    checks["cnpj"] = bool(cnpj) and (cnpj in flat)
    checks["inscricao"] = bool(registration) and (registration in flat)
    checks["ok"] = bool(checks["readable"] and (checks["cnpj"] or checks["inscricao"]))
    return checks


def _refusal(portal: Portal) -> str | None:
    loc = portal.first_visible(portal.page.locator(_REFUSAL_CSS))
    if loc is None:
        return None
    try:
        return re.sub(r"\s+", " ", loc.inner_text()).strip() or None
    except PwError:
        return None


def emit_statement(portal: Portal, job: Job, registration: str, wait_ms: int = PDF_WAIT_MS) -> StatementResult:
    """Clica uma vez em "Extrato Débito" e espera o PDF."""
    page = portal.page
    if page.evaluate(_ROW_SELECTED_JS):
        portal.fail("o extrato já abriu com débitos marcados; o extrato precisa sair sem nada marcado.", NeedsIntervention)
    catcher = PdfCatcher(page.context)
    button = statement_button(portal)
    button.click()
    log.info("  · cliquei em Extrato Débito (uma vez)")
    deadline = datetime.now().timestamp() + wait_ms / 1000
    refused_at: float | None = None
    refused_text: str | None = None
    while True:
        got = catcher.take()
        if got:
            data, name = got
            checks = check_statement_pdf(data, job.cnpj, registration or job.registration)
            return StatementResult("emitido", pdf=data, file_name=safe_statement_name(name, registration or job.registration), checks=checks)
        now = datetime.now().timestamp()
        # Depois do clique a página pode estar trocando (envio do formulário): leitura que falhar fica para a próxima volta.
        try:
            busy = portal.busy()
            text = _refusal(portal)
        except PwError:
            busy, text = True, None
        if catcher.not_pdf and not busy:
            return StatementResult("falhou", "O portal devolveu um arquivo que não é PDF no Extrato Débito.", failed_step=STEP_STATEMENT)
        if text and refused_at is None:
            refused_at, refused_text = now, text
        if refused_at is not None and now - refused_at >= ERROR_GRACE_MS / 1000 and not busy:
            return StatementResult("falhou", f'O portal não emitiu o extrato: "{(refused_text or "")[:200]}"', failed_step=STEP_STATEMENT)
        if now >= deadline:
            return StatementResult("falhou", "Cliquei em Extrato Débito, mas o portal não devolveu o PDF a tempo. Peça de novo.", failed_step=STEP_STATEMENT)
        try:
            page.wait_for_timeout(300)
        except PwError:
            pass


def read_debts(portal: Portal) -> tuple[list[dict] | None, bool | None]:
    """Lê os débitos da tela do extrato (todas as páginas), para o sistema atualizar as taxas.

    Só leitura: não marca linha nem muda filtro. Se a leitura falhar, o extrato sai mesmo assim (sem a lista).
    Lista com mais de uma página: volta para a primeira antes do clique, como o portal abriu."""
    try:
        items, complete, pages = portal._read_pages()
    except (PortalError, PwError) as exc:
        log.warning("  · não consegui ler a lista de débitos (%s): o extrato segue sem atualizar as taxas", getattr(exc, "message", exc.__class__.__name__))
        return None, None
    log.info("  · %s débito(s) lido(s) na tela (%s página(s))%s", len(items), pages, "" if complete else ", lista incompleta")
    if pages > 1:
        _back_to_first_page(portal)
    return items, complete


def _back_to_first_page(portal: Portal) -> None:
    """Depois de ler várias páginas, volta a lista para a primeira (melhor esforço: o extrato não depende disso)."""
    try:
        first = portal.first_visible(portal.page.locator(".ui-paginator-first:not(.ui-state-disabled)"))
        if first is not None:
            first.click()
            portal.wait_processing()
    except PwError:
        pass


def run_statement(
    pw: Playwright,
    settings: Settings,
    job: StatementJob,
    secret: str,
    report: Callable[[str], None],
    *,
    visible: bool = False,
    sel: dict | None = None,
    context_hook: Callable | None = None,
    wait_ms: int = PDF_WAIT_MS,
) -> StatementResult:
    """Extrato de uma empresa. Antes do PDF, levanta PortalError (nada guardado) ou Cancelled."""

    def work(portal: Portal) -> StatementResult:
        state = portal.login(job.job.cnpj, secret)
        registration = portal.choose_registration(job.job, state)
        if job.job.registration and registration and registration != job.job.registration:
            portal.fail(f"o portal abriu a inscrição {registration}, e a empresa é da {job.job.registration}.", NeedsIntervention)
        portal.open_statement(job.job)
        ex = portal.s["extrato"]
        # Espera a lista carregar (com débitos ou vazia) antes do clique.
        if portal.wait_any({"tabela": lambda: portal._debts_table() is not None, "vazio": lambda: portal.shows(ex["vazio"])}) is None:
            portal.fail("Não encontrei a lista de débitos (o portal pode ter mudado).")
        portal.go(STEP_READ_DEBTS)
        items, complete = read_debts(portal)
        portal.go(STEP_STATEMENT)  # último ponto em que um "Cancelar" ainda vale
        result = emit_statement(portal, job.job, registration, wait_ms)
        result.registration, result.items, result.complete = registration or job.job.registration, items, complete
        if result.outcome == "emitido":
            log.info("  ✓ extrato recebido (%s KB, conferido: %s)", len(result.pdf or b"") // 1024, "sim" if (result.checks or {}).get("ok") else "não")
        return result

    return run_flow(pw, settings, report, work, visible=visible, sel=sel, context_hook=context_hook, accept_downloads=True)


__all__ = [
    "STEP_READ_DEBTS",
    "STEP_SAVE_STATEMENT",
    "STEP_STATEMENT",
    "StatementJob",
    "StatementResult",
    "check_statement_pdf",
    "emit_statement",
    "read_debts",
    "run_statement",
    "safe_statement_name",
]
