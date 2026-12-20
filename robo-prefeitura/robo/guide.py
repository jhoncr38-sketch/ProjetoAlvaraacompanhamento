"""Etapa 3: guia da Prefeitura para as taxas escolhidas no sistema (Portal THE 4).

Duas tarefas, cada uma numa sessão nova e anônima (como a busca):
- prévia: entra, abre o extrato, marca só os lançamentos da guia e lê o resumo "Selecionado". NÃO emite nada.
- emissão: faz o mesmo e confere se o portal mostra exatamente a prévia que a pessoa confirmou no sistema; só então
  clica em "Emitir Guia", uma única vez, e guarda o PDF que o portal devolver.

Depois do clique, qualquer dúvida vira "incerta" e nunca um segundo clique: alguém confere no portal. O robô nunca
paga, nunca parcela e nunca envia a guia para o cliente.
"""

from __future__ import annotations

import io
import logging
import re
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from typing import Callable

from playwright.sync_api import Error as PwError
from playwright.sync_api import Locator, Playwright

from . import parse
from .config import Settings
from .portal import STEP_OPEN, Job, NeedsIntervention, Portal, PortalError, run_flow

log = logging.getLogger("robo")

STEP_SELECT = "Marcando os lançamentos da guia"
STEP_CHECK = "Conferindo os valores com a prévia confirmada"
STEP_EMIT = "Emitindo a guia (um clique)"
STEP_SAVE = "Guardando o PDF da guia"

# Teresina não tem horário de verão: o "hoje" do portal é sempre UTC-3.
TERESINA = timezone(timedelta(hours=-3))
WEEKDAYS = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"]

# Depois do clique: quanto esperar pelo PDF, e quanto esperar ainda depois de um aviso de erro (o PDF pode vir junto).
PDF_WAIT_MS = 90_000
ERROR_GRACE_MS = 4_000

# Só estes avisos querem dizer "o portal recusou" (ex.: "Data do cálculo deve ser um dia útil."). Um aviso
# informativo não decide nada: o robô continua esperando o PDF.
_REFUSAL_CSS = (
    ".ui-messages-error, .ui-message-error, .ui-growl-message-error, .alert-danger, "
    "#toast-container .toast-error, #toast-container .toast-warning"
)
_ANY_MESSAGE_CSS = ".ui-messages, .ui-growl-message, #toast-container .toast, .alert"

# Linha marcada no extrato (PrimeFaces): aria-selected, destaque da linha ou caixa marcada.
_ROW_SELECTED_JS = """
(tr) => tr.getAttribute('aria-selected') === 'true' || tr.classList.contains('ui-state-highlight')
  || !!tr.querySelector('input[type=checkbox]:checked')
"""

_SELECTED_RE = re.compile(r"SELECIONADO\s*:?\s*(\d+)\s*DEBITOS?(?:\s*/\s*QTD\s*GUIAS?\s*:?\s*(\d+))?(?:\s*/\s*VLR\s*EMOLUMENTO\s*:?\s*([\d.,]+))?")


class GuideError(PortalError):
    """Falha antes do clique em "Emitir Guia": nada foi emitido; dá para conferir de novo."""


@dataclass
class GuideItem:
    fee_id: str
    tax_name: str
    fiscal_year: int | None
    installment: str | None
    entry_code: str | None
    due_date: str | None
    total: str | None

    @classmethod
    def from_api(cls, data: dict) -> "GuideItem":
        year = data.get("fiscal_year")
        total = data.get("total")
        return cls(
            fee_id=str(data["fee_id"]),
            tax_name=data.get("tax_name") or "",
            fiscal_year=int(year) if year not in (None, "") else None,
            installment=(str(data["installment"]) if data.get("installment") not in (None, "") else None),
            entry_code=(str(data["entry_code"]) if data.get("entry_code") not in (None, "") else None),
            due_date=data.get("due_date"),
            total=None if total in (None, "") else str(Decimal(str(total)).quantize(Decimal("0.01"))),
        )

    def label(self) -> str:
        parts = [self.tax_name or "taxa"]
        if self.fiscal_year:
            parts.append(str(self.fiscal_year))
        if self.installment:
            parts.append(f"parcela {self.installment}")
        if self.entry_code:
            parts.append(f"cód. {self.entry_code}")
        return " ".join(parts)


def _installment(value: str | None) -> str:
    v = parse.only_alnum(value)
    return v.lstrip("0") or v


def matches(item: GuideItem, row: dict) -> bool:
    """A linha do extrato é este lançamento? Confere tudo o que a taxa tem: código, exercício, parcela e tributo."""
    if parse.norm_text(row.get("tax_name")) != parse.norm_text(item.tax_name):
        return False
    if item.entry_code and parse.only_alnum(row.get("entry_code")) != parse.only_alnum(item.entry_code):
        return False
    if item.fiscal_year is not None and row.get("fiscal_year") != item.fiscal_year:
        return False
    if item.installment and _installment(row.get("installment")) != _installment(item.installment):
        return False
    return True


@dataclass
class GuideJob:
    job: Job
    kind: str  # previa_guia | emissao_guia
    guide_id: str
    items: list[GuideItem]
    confirmed_preview: dict | None

    @classmethod
    def from_api(cls, data: dict) -> "GuideJob":
        guide = data.get("guide") or {}
        items = [GuideItem.from_api(i) for i in guide.get("items") or []]
        if not items:
            raise PortalError("A guia veio sem taxas.", STEP_OPEN)
        return cls(
            job=Job.from_api({**data, "fiscal_years": None}),
            kind=data.get("kind") or "",
            guide_id=str(guide.get("guide_id") or ""),
            items=items,
            confirmed_preview=guide.get("confirmed_preview"),
        )

    @property
    def emission(self) -> bool:
        return self.kind == "emissao_guia"


@dataclass
class GuideResult:
    outcome: str  # previa | mudou | emitida | pendente | incerta
    message: str | None = None
    preview: dict | None = None
    pdf: bytes | None = None
    file_name: str | None = None
    checks: dict | None = None
    failed_step: str | None = None
    differences: list[str] = field(default_factory=list)


def today_in_teresina(now: datetime | None = None) -> date:
    return (now or datetime.now(timezone.utc)).astimezone(TERESINA).date()


def money_br(value: str | Decimal) -> str:
    """Decimal('1234.5') → '1.234,50' (como o portal e a guia escrevem)."""
    v = Decimal(str(value)).quantize(Decimal("0.01"))
    return f"{v:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")


# ---------------------------------------------------------------- prévia: marcar e ler o resumo
class GuidePortal:
    """As telas da guia, por cima do Portal (entrar, escolher o cadastro, abrir o extrato)."""

    def __init__(self, portal: Portal, job: GuideJob) -> None:
        self.p = portal
        self.job = job
        self.clicked = False

    @property
    def page(self):
        return self.p.page

    def _rows(self):
        table = self.p._debts_table()
        if table is None:
            self.p.fail("Não encontrei a tabela de débitos (o portal pode ter mudado).")
        assert table is not None
        mapping = parse.map_headers(table.headers)
        rows = [parse.row_to_item(mapping, r) if any(c.strip() for c in r) else {} for r in table.rows]
        return table, rows

    def _row_locator(self, table, ri: int) -> Locator:
        return self.page.locator("table").nth(table.index).locator("xpath=./tbody/tr").nth(ri + table.offset)

    def _selected_flags(self, table) -> list[bool]:
        rows = self.page.locator("table").nth(table.index).locator("xpath=./tbody/tr")
        flags = rows.evaluate_all(f"(trs) => trs.map({_ROW_SELECTED_JS})")
        return [bool(f) for f in flags[table.offset :]]

    def _is_selected(self, item: GuideItem) -> bool:
        table, where, _ = self.locate()
        return self._selected_flags(table)[where[item.fee_id]]

    def locate(self) -> tuple[object, dict[str, int], dict[str, dict]]:
        """Acha a linha de cada taxa da guia no extrato (exatamente uma linha para cada)."""
        table, rows = self._rows()
        where: dict[str, int] = {}
        found: dict[str, dict] = {}
        missing: list[str] = []
        for item in self.job.items:
            hits = [ri for ri, row in enumerate(rows) if row and matches(item, row)]
            if len(hits) > 1:
                self.p.fail(f"o extrato mostra mais de uma linha para {item.label()}: confira no portal.", NeedsIntervention)
            if not hits:
                missing.append(item.label())
                continue
            if hits[0] in where.values():
                self.p.fail(f"duas taxas da guia apontam para a mesma linha do extrato ({item.label()}).", NeedsIntervention)
            where[item.fee_id] = hits[0]
            found[item.fee_id] = rows[hits[0]]
        if missing:
            more = " O extrato tem mais páginas: por enquanto a guia só reúne débitos da primeira página." if self.p._next_button() else ""
            self.p.fail(
                "Não encontrei no extrato da Prefeitura: " + "; ".join(missing)
                + ". Pode ter sido paga ou parcelada: tire da guia e confira de novo." + more,
                GuideError,
            )
        return table, where, found

    def read_selected_summary(self) -> dict | None:
        """Linha "Selecionado: N débitos / Qtd Guias: Q / Vlr Emolumento: E" (só existe com alguma linha marcada)."""
        for t in self.p.read_tables():
            for row in t.rows:
                if not row:
                    continue
                first = parse.strip_accents(row[0]).upper()
                m = _SELECTED_RE.search(first)
                if not m:
                    continue
                i_total = self.p.col(t.headers, ["Total"])
                i_upd = self.p.col(t.headers, ["Vlr Atualizado", "Valor Atualizado"])
                cell = lambda i: row[i] if i is not None and i < len(row) else ""  # noqa: E731
                return {
                    "count": int(m.group(1)),
                    "guides": int(m.group(2)) if m.group(2) else None,
                    "emolument": parse.parse_money(m.group(3)) if m.group(3) else None,
                    "updated": parse.parse_money(cell(i_upd)),
                    "total": parse.parse_money(cell(i_total)),
                }
        return None

    def select(self) -> dict:
        """Marca só as linhas da guia e devolve a prévia (o que o portal mostra agora)."""
        self.p.go(STEP_SELECT)
        before = self.read_selected_summary()
        if before and before["count"]:
            self.p.fail("o extrato abriu com débitos já marcados: o robô não mexe numa seleção que não fez.", NeedsIntervention)

        for item in self.job.items:
            # A tela pode se redesenhar depois de cada marcação: acha a linha de novo, pelo conteúdo.
            table, where, _ = self.locate()
            ri = where[item.fee_id]
            row = self._row_locator(table, ri)
            if self._selected_flags(table)[ri]:
                continue
            box = self.p.first_visible(row.locator("td.ui-selection-column .ui-chkbox-box, .ui-chkbox-box"))
            if box is None:
                box = self.p.first_visible(row.locator("input[type=checkbox]"))
            if box is None:
                self.p.fail(f"não encontrei a caixa de marcar de {item.label()} (o portal pode ter mudado).")
            assert box is not None
            box.click()
            self.p.wait_processing()
            if not self.p.wait_any({"marcada": lambda: self._is_selected(item)}):
                self.p.fail(f"o portal não marcou {item.label()}.")

        n = len(self.job.items)
        state = self.p.wait_any({"ok": lambda: (s := self.read_selected_summary()) is not None and s["count"] == n})
        table, where, found = self.locate()
        flags = self._selected_flags(table)
        extra = [i for i, f in enumerate(flags) if f and i not in where.values()]
        if extra:
            self.p.fail("há outras linhas marcadas no extrato além das da guia: o robô parou sem emitir.", NeedsIntervention)
        if not all(flags[ri] for ri in where.values()):
            self.p.fail("nem todas as taxas da guia ficaram marcadas no extrato.")
        summary = self.read_selected_summary()
        if state is None or summary is None or summary["count"] != n:
            shown = summary["count"] if summary else 0
            self.p.fail(f'o resumo "Selecionado" do portal mostra {shown} débito(s), e a guia tem {n}.')
        assert summary is not None

        # O total do resumo tem que bater com a soma das linhas marcadas (com ou sem o emolumento).
        totals = [found[i.fee_id].get("total") for i in self.job.items]
        if summary["total"] is None or any(t is None for t in totals):
            self.p.fail("não consegui ler os valores das linhas marcadas e do resumo.")
        rows_sum = sum(Decimal(t) for t in totals)  # type: ignore[arg-type]
        emol = Decimal(summary["emolument"] or "0")
        total = Decimal(summary["total"])
        if total == rows_sum:
            summary["includes_emolument"] = False
        elif total == rows_sum + emol:
            summary["includes_emolument"] = True
        else:
            self.p.fail(f"o total do resumo ({money_br(total)}) não bate com a soma das linhas marcadas ({money_br(rows_sum)}).")
        summary["rows_total"] = str(rows_sum.quantize(Decimal("0.01")))

        items = []
        for item in self.job.items:
            row = found[item.fee_id]
            items.append(
                {
                    "fee_id": item.fee_id,
                    "tax_name": row.get("tax_name") or item.tax_name,
                    "fiscal_year": row.get("fiscal_year"),
                    "installment": row.get("installment"),
                    "entry_code": row.get("entry_code"),
                    "due_date": row.get("due_date"),
                    "updated_amount": row.get("updated_amount"),
                    "charges_amount": row.get("charges_amount"),
                    "total": row.get("total"),
                    "municipal_status": row.get("municipal_status"),
                }
            )
        return {
            "items": items,
            "summary": summary,
            "registration": self.job.job.registration or None,
            "read_at": datetime.now(TERESINA).isoformat(timespec="seconds"),
            "read_on": today_in_teresina().isoformat(),
        }

    # ------------------------------------------------------------ emissão: um clique, uma vez
    def emit_button(self) -> Locator:
        names = self.p.s["extrato"]["emitir"]
        found: list[Locator] = []
        for name in names:
            for role in ("button", "link"):
                loc = self.page.get_by_role(role, name=name, exact=True)  # type: ignore[arg-type]
                for i in range(min(loc.count(), 5)):
                    if loc.nth(i).is_visible():
                        found.append(loc.nth(i))
        if len(found) != 1:
            self.p.fail(f'esperava um único botão "{names[0]}" visível no extrato e achei {len(found)}.', NeedsIntervention)
        return found[0]

    def click_emit_once(self) -> None:
        if self.clicked:
            raise RuntimeError("segundo clique em Emitir Guia bloqueado")
        button = self.emit_button()
        self.clicked = True  # antes do clique: se o clique der erro no meio, a emissão já é "incerta"
        button.click()

    def refusal(self) -> str | None:
        loc = self.p.first_visible(self.page.locator(_REFUSAL_CSS))
        if loc is None:
            return None
        try:
            return re.sub(r"\s+", " ", loc.inner_text()).strip() or None
        except PwError:
            return None

    def any_message(self) -> str | None:
        loc = self.p.first_visible(self.page.locator(_ANY_MESSAGE_CSS))
        if loc is None:
            return None
        try:
            return re.sub(r"\s+", " ", loc.inner_text()).strip() or None
        except PwError:
            return None


def compare(confirmed: dict | None, current: dict) -> list[str]:
    """O que mudou entre a prévia confirmada e o que o portal mostra agora (vazio = igual)."""
    if not confirmed:
        return ["não há prévia confirmada"]
    diffs: list[str] = []
    old_items = {str(i.get("fee_id")): i for i in confirmed.get("items") or []}
    new_items = {str(i.get("fee_id")): i for i in current.get("items") or []}
    if set(old_items) != set(new_items):
        diffs.append("as taxas da guia mudaram")
    for fee_id, new in new_items.items():
        old = old_items.get(fee_id)
        if old and _dec(old.get("total")) != _dec(new.get("total")):
            diffs.append(f"{new.get('tax_name')} {new.get('fiscal_year') or ''}: de {_br(old.get('total'))} para {_br(new.get('total'))}".strip())
    so, sn = confirmed.get("summary") or {}, current.get("summary") or {}
    for key, label in (("count", "quantidade de débitos"), ("guides", "quantidade de guias")):
        if so.get(key) != sn.get(key):
            diffs.append(f"{label}: de {so.get(key)} para {sn.get(key)}")
    for key, label in (("total", "total"), ("emolument", "emolumento")):
        if _dec(so.get(key)) != _dec(sn.get(key)):
            diffs.append(f"{label}: de {_br(so.get(key))} para {_br(sn.get(key))}")
    return diffs


def _dec(v) -> Decimal | None:
    if v in (None, ""):
        return None
    return Decimal(str(v)).quantize(Decimal("0.01"))


def _br(v) -> str:
    d = _dec(v)
    return "—" if d is None else money_br(d)


# ---------------------------------------------------------------- PDF
class PdfCatcher:
    """Junta o que o portal devolver depois do clique: download (o botão escondido "btnDownloadArquivo"), aba nova
    ou resposta em PDF. Os arquivos ficam na pasta temporária do navegador, apagada quando a sessão fecha."""

    def __init__(self, context) -> None:
        self.downloads: list = []
        self.responses: list = []
        self.not_pdf: list[str] = []
        self._seen: set[int] = set()
        context.on("page", self._watch)
        context.on("response", self._on_response)
        for p in context.pages:
            self._watch(p)

    def _watch(self, page) -> None:
        page.on("download", self._on_download)

    def _on_download(self, download) -> None:
        self.downloads.append(download)

    def _on_response(self, response) -> None:
        try:
            headers = response.headers
        except PwError:
            return
        kind = (headers.get("content-type") or "").lower()
        disposition = (headers.get("content-disposition") or "").lower()
        if "pdf" in kind or ".pdf" in disposition:
            self.responses.append(response)

    def take(self) -> tuple[bytes, str] | None:
        """O primeiro PDF que já chegou (começa com %PDF-), com o nome sugerido."""
        for d in list(self.downloads):
            if id(d) in self._seen:
                continue
            try:
                path = d.path()
            except PwError:
                continue
            self._seen.add(id(d))
            if not path:
                continue
            data = Path(path).read_bytes()
            if data.startswith(b"%PDF-"):
                return data, d.suggested_filename or ""
            self.not_pdf.append(d.suggested_filename or "arquivo")
        for r in list(self.responses):
            if id(r) in self._seen:
                continue
            self._seen.add(id(r))
            try:
                data = r.body()
            except PwError:
                continue  # virou download: chega pelo outro caminho
            if data.startswith(b"%PDF-"):
                name = ""
                m = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";]+)', r.headers.get("content-disposition") or "", re.I)
                if m:
                    name = m.group(1)
                return data, name
            self.not_pdf.append("resposta")
        return None


def safe_file_name(name: str, registration: str) -> str:
    base = re.sub(r"[^\w.\-]+", "_", parse.strip_accents(name or "")).strip("._")
    if not base.lower().endswith(".pdf") or len(base) < 5:
        base = f"guia-prefeitura-{registration or 'empresa'}-{today_in_teresina().isoformat()}.pdf"
    return base[:120]


def check_pdf(data: bytes, cnpj: str, registration: str, preview: dict) -> dict:
    """Confere o PDF sem guardar o texto: só sim/não e contagens. ok = dá para confiar sem abrir."""
    checks: dict = {"ok": False, "pages": 0, "readable": False, "cnpj": False, "inscricao": False, "total": False,
                    "codes_found": 0, "codes": 0, "size": len(data)}
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        checks["pages"] = len(reader.pages)
        text = "\n".join((pg.extract_text() or "") for pg in list(reader.pages)[:10])
    except Exception:  # noqa: BLE001 - PDF que não abre: fica para alguém conferir
        checks["error"] = "o PDF não abriu para leitura"
        return checks
    flat = parse.only_alnum(text)
    compact = re.sub(r"\s+", "", text)
    checks["readable"] = len(flat) >= 20
    checks["cnpj"] = bool(cnpj) and (cnpj in flat)
    checks["inscricao"] = bool(registration) and (registration in flat)
    codes = [parse.only_alnum(i.get("entry_code")) for i in preview.get("items") or [] if i.get("entry_code")]
    checks["codes"] = len(codes)
    checks["codes_found"] = sum(1 for c in codes if c and c in flat)
    summary = preview.get("summary") or {}
    amounts: set[str] = set()
    for key in ("total", "rows_total"):
        if summary.get(key):
            amounts.add(money_br(summary[key]))
    if summary.get("rows_total") and summary.get("emolument"):
        amounts.add(money_br(Decimal(summary["rows_total"]) + Decimal(summary["emolument"])))
    checks["total"] = any(a in compact for a in amounts)
    all_codes = checks["codes"] > 0 and checks["codes_found"] == checks["codes"]
    checks["ok"] = bool(checks["readable"] and (checks["cnpj"] or checks["inscricao"]) and (checks["total"] or all_codes))
    return checks


# ---------------------------------------------------------------- tarefa completa
def emit(gp: GuidePortal, preview: dict, wait_ms: int = PDF_WAIT_MS) -> GuideResult:
    """Clica em "Emitir Guia" uma vez e espera o PDF. Daqui para frente nada levanta erro: vira um resultado."""
    portal = gp.p
    job = gp.job.job
    try:
        catcher = PdfCatcher(gp.page.context)
        gp.click_emit_once()
        log.info("  · cliquei em Emitir Guia (uma vez)")
        page = gp.page
        deadline = datetime.now().timestamp() + wait_ms / 1000
        refused_at: float | None = None
        refused_text: str | None = None
        last_note: str | None = None
        while True:
            got = catcher.take()
            if got:
                data, name = got
                checks = check_pdf(data, job.cnpj, job.registration, preview)
                return GuideResult("emitida", preview=preview, pdf=data, file_name=safe_file_name(name, job.registration), checks=checks)
            now = datetime.now().timestamp()
            if catcher.not_pdf and not portal.busy():
                return GuideResult(
                    "incerta",
                    "O portal devolveu um arquivo que não é PDF depois de Emitir Guia. Confira no portal antes de emitir de novo.",
                    preview=preview,
                    failed_step=STEP_EMIT,
                )
            text = gp.refusal()
            if text and refused_at is None:
                refused_at, refused_text = now, text
            if refused_at is not None and now - refused_at >= ERROR_GRACE_MS / 1000 and not portal.busy():
                return GuideResult("pendente", f'O portal não emitiu a guia: "{refused_text[:200]}"', preview=preview, failed_step=STEP_EMIT)  # type: ignore[index]
            if not text:
                last_note = gp.any_message() or last_note
            if now >= deadline:
                extra = f' O portal mostrou: "{last_note[:160]}".' if last_note else ""
                return GuideResult(
                    "incerta",
                    "Cliquei em Emitir Guia, mas o portal não devolveu o PDF a tempo." + extra
                    + " Confira no portal (Extrato/Guia) antes de emitir de novo.",
                    preview=preview,
                    failed_step=STEP_EMIT,
                )
            page.wait_for_timeout(300)
    except Exception as exc:  # noqa: BLE001 - depois do clique, qualquer erro é "incerta"
        if not gp.clicked:
            raise
        log.warning("  ✗ erro depois do clique em Emitir Guia: %s", exc.__class__.__name__)
        return GuideResult(
            "incerta",
            "O robô teve um problema logo depois de clicar em Emitir Guia. Confira no portal antes de emitir de novo.",
            preview=preview,
            failed_step=STEP_EMIT,
        )


def run_guide(
    pw: Playwright,
    settings: Settings,
    job: GuideJob,
    secret: str,
    report: Callable[[str], None],
    *,
    visible: bool = False,
    sel: dict | None = None,
    context_hook: Callable | None = None,
    today: date | None = None,
    wait_ms: int = PDF_WAIT_MS,
) -> GuideResult:
    """Prévia ou emissão da guia de uma empresa. Antes do clique, levanta PortalError (nada emitido) ou Cancelled."""
    day = today or today_in_teresina()
    if job.emission and day.weekday() >= 5:
        # Não abre nem o portal: ele recusa ("Data do cálculo deve ser um dia útil.").
        return GuideResult(
            "pendente",
            f"Hoje é {WEEKDAYS[day.weekday()]}: o portal só emite guia em dia útil. Peça de novo num dia útil.",
            failed_step=STEP_OPEN,
        )

    def work(portal: Portal) -> GuideResult:
        state = portal.login(job.job.cnpj, secret)
        registration = portal.choose_registration(job.job, state)
        if job.job.registration and registration and registration != job.job.registration:
            portal.fail(f"o portal abriu a inscrição {registration}, e a guia é da {job.job.registration}.", NeedsIntervention)
        portal.open_statement(job.job)
        gp = GuidePortal(portal, job)
        preview = gp.select()
        preview["registration"] = registration or preview.get("registration")
        if not job.emission:
            log.info("  ✓ prévia: %s débito(s), total %s", preview["summary"]["count"], preview["summary"]["total"])
            return GuideResult("previa", preview=preview)
        portal.go(STEP_CHECK)
        diffs = compare(job.confirmed_preview, preview)
        if diffs:
            log.info("  · valores mudaram desde a prévia: %s", "; ".join(diffs))
            return GuideResult("mudou", preview=preview, differences=diffs)
        portal.go(STEP_EMIT)  # último ponto em que um "Cancelar" ainda vale
        return emit(gp, preview, wait_ms)

    return run_flow(
        pw, settings, report, work, visible=visible, sel=sel, context_hook=context_hook, accept_downloads=job.emission
    )


__all__ = [
    "GuideItem",
    "GuideJob",
    "GuideResult",
    "GuideError",
    "STEP_CHECK",
    "STEP_EMIT",
    "STEP_SAVE",
    "STEP_SELECT",
    "check_pdf",
    "compare",
    "matches",
    "money_br",
    "run_guide",
    "today_in_teresina",
]
