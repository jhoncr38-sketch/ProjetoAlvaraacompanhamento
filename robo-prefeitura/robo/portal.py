"""Navegação no Portal THE 4 (Prefeitura de Teresina) para UMA empresa, numa sessão nova e anônima.

Cada busca abre um navegador novo, sem perfil, cookies ou downloads de outra empresa, e fecha tudo no fim,
mesmo com erro ou cancelamento. Os elementos são achados por rótulos, nomes e cabeçalhos (selectors.py),
nunca por posição na tela. O robô nunca paga, parcela nem envia nada ao cliente; a guia (guide.py) só sai
depois de uma prévia confirmada no sistema.
"""

from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from typing import Callable, TypeVar
from urllib.parse import urlparse

from playwright.sync_api import Error as PwError
from playwright.sync_api import Locator, Page, Playwright
from playwright.sync_api import TimeoutError as PwTimeout

from . import parse
from . import selectors as selectors_module
from .config import Settings, allowed_portal_host

log = logging.getLogger("robo")

STEP_OPEN = "Abrindo o portal da Prefeitura"
STEP_LOGIN = "Entrando com a senha da empresa"
STEP_CADASTRO = "Conferindo o cadastro (CNPJ e inscrição)"
STEP_EXTRATO = "Lendo o extrato (Extrato/Guia)"
STEP_IMPORT = "Importando as taxas"

MAX_PAGES = 60

T = TypeVar("T")


class PortalError(Exception):
    """Falha numa etapa (tela inesperada, portal fora do ar). O lote segue com as outras empresas."""

    outcome = "falhou"

    def __init__(self, message: str, step: str | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.step = step


class PasswordRejected(PortalError):
    outcome = "senha_recusada"


class NeedsIntervention(PortalError):
    outcome = "intervencao"


class Cancelled(Exception):
    pass


@dataclass
class Job:
    job_id: str
    company_id: str
    cnpj: str
    legal_name: str
    registration: str
    fiscal_years: list[int] | None
    sealed_secret: str

    @classmethod
    def from_api(cls, data: dict) -> "Job":
        years = data.get("fiscal_years") or None
        return cls(
            job_id=data["job_id"],
            company_id=data["company_id"],
            cnpj=parse.only_alnum(data.get("cnpj")),
            legal_name=data.get("legal_name") or "",
            registration=parse.only_alnum(data.get("municipal_registration")),
            fiscal_years=sorted(int(y) for y in years) if years else None,
            sealed_secret=data["sealed_secret"],
        )


@dataclass
class SearchResult:
    registration: str
    items: list[dict]
    complete: bool
    message: str | None = None
    pages: int = 0


def format_cnpj(cnpj: str) -> str:
    c = parse.only_alnum(cnpj)
    return f"{c[:2]}.{c[2:5]}.{c[5:8]}/{c[8:12]}-{c[12:14]}" if len(c) == 14 else c


def _pattern(texts: list[str], ignore_case: bool = True) -> re.Pattern:
    return re.compile("|".join(re.escape(t) for t in texts), re.I if ignore_case else 0)


# Avisos de erro do portal (PrimeFaces/Bootstrap/toastr). Na tela de acesso aparecem dentro de .messageheader; ao
# pedir a guia, o portal mostrou o erro num aviso flutuante (toastr): "Data do cálculo deve ser um dia útil."
_ERROR_CSS = (
    ".ui-messages-error, .ui-message-error, .ui-growl-message-error, .alert-danger, .messageheader .ui-messages, "
    "#toast-container .toast-error, #toast-container .toast-warning"
)

# Lê todas as tabelas da página: cabeçalhos e células (texto), inclusive colunas fora da área visível.
# O portal usa tabelas PrimeFaces "roláveis": um pedaço só com os títulos (sem linhas), outro com os títulos
# repetidos e as linhas. A linha "nenhum registro" vira uma linha vazia e marca a tabela como vazia.
_READ_TABLES_JS = r"""
() => {
  const text = (el) => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  return [...document.querySelectorAll('table')].map((t, index) => {
    let headers = [...t.querySelectorAll(':scope > thead > tr > th, :scope > thead > tr > td')].map(text);
    const bodyRows = [...t.querySelectorAll(':scope > tbody > tr')];
    let offset = 0;
    if (!headers.length && bodyRows.length && bodyRows[0].querySelector(':scope > th')) {
      headers = [...bodyRows[0].querySelectorAll(':scope > th, :scope > td')].map(text);
      bodyRows.shift();
      offset = 1;
    }
    if (!headers.length) {
      const grid = t.closest('.ui-datatable');
      const head = grid && grid.querySelector('thead');
      if (head) headers = [...head.querySelectorAll('th')].map(text);
    }
    const isEmpty = (tr) => tr.classList.contains('ui-datatable-empty-message');
    const empty = bodyRows.some(isEmpty);
    const rows = bodyRows.map((tr) => (isEmpty(tr) ? [] : [...tr.querySelectorAll(':scope > td')].map(text)));
    return { index, headers, rows, offset, empty };
  });
}
"""

# Texto do quadro que tem o título (ex.: "Dados Empresa"), subindo até um bloco que mostre um CNPJ/CPF.
# Olha o texto próprio de cada elemento (o título pode vir junto de um ícone, como no portal real).
_PANEL_TEXT_JS = r"""
(titles) => {
  const norm = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
  const wanted = titles.map(norm);
  const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ');
  const doc = /CNPJ|CPF|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}/;
  for (const el of document.querySelectorAll('body *')) {
    const t = norm(own(el));
    if (!t || !wanted.some((w) => t === w || t.startsWith(w))) continue;
    let box = el;
    for (let i = 0; i < 8 && box; i++) {
      if (doc.test(norm(box.innerText))) return box.innerText;
      box = box.parentElement;
    }
  }
  return '';
}
"""

# "Processando..." de verdade na tela? O portal deixa o aviso na página depois de usado, só transparente
# (SweetAlert): por isso confere estilo (opacidade, display, visibility) de cada ancestral, não só se existe.
_BUSY_JS = r"""
(words) => {
  if (document.querySelector('.swal-overlay--show-modal')) return true;
  const re = new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');
  const shown = (el) => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  return [...document.querySelectorAll('body *')].some((el) => el.children.length === 0 && re.test(el.textContent || '') && shown(el));
}
"""


@dataclass
class _Table:
    index: int
    headers: list[str]
    rows: list[list[str]]
    offset: int
    empty: bool = False


class Portal:
    def __init__(self, page: Page, settings: Settings, sel: dict, report: Callable[[str], None]) -> None:
        self.page = page
        self.settings = settings
        self.s = sel
        self.report = report
        self.step: str | None = None

    # ---------- utilidades ----------
    def go(self, step: str) -> None:
        self.step = step
        log.info("  · %s", step)
        self.report(step)

    def fail(self, message: str, cls: type[PortalError] = PortalError) -> None:
        raise cls(message, self.step)

    @staticmethod
    def first_visible(locator: Locator, limit: int = 12) -> Locator | None:
        """O primeiro elemento VISÍVEL (o portal tem campos e menus escondidos com as mesmas palavras)."""
        try:
            n = min(locator.count(), limit)
        except PwError:
            return None
        for i in range(n):
            item = locator.nth(i)
            try:
                if item.is_visible():
                    return item
            except PwError:
                continue
        return None

    def visible(self, locator: Locator) -> bool:
        return self.first_visible(locator) is not None

    def texts(self, keys: list[str]) -> Locator:
        return self.page.get_by_text(_pattern(keys))

    def shows(self, keys: list[str]) -> bool:
        return self.visible(self.texts(keys))

    def shows_title(self, keys: list[str]) -> bool:
        """Título da tela, com maiúsculas e minúsculas exatas: "SELECIONAR CADASTRO" não é o item de menu
        "Selecionar cadastro"."""
        return self.visible(self.page.get_by_text(_pattern(keys, ignore_case=False)))

    def check_origin(self) -> None:
        u = urlparse(self.page.url)
        host = u.hostname or ""
        if u.scheme != "https" or not allowed_portal_host(host) or host != self.settings.portal_host:
            raise PortalError("O endereço aberto não é o do portal oficial da Prefeitura: o robô não preencheu a senha.", self.step)

    def wait_any(self, checks: dict[str, Callable[[], bool]], timeout_ms: int | None = None) -> str | None:
        """Espera o primeiro estado visível (com limite de tempo); nunca uma pausa fixa às cegas."""
        deadline = time.monotonic() + (timeout_ms or self.settings.step_timeout_ms) / 1000
        while True:
            for key, check in checks.items():
                if check():
                    return key
            if time.monotonic() >= deadline:
                return None
            self.page.wait_for_timeout(250)

    def busy(self) -> bool:
        try:
            return bool(self.page.evaluate(_BUSY_JS, self.s["processando"]))
        except PwError:
            return True  # a página está trocando de endereço

    def wait_processing(self) -> None:
        deadline = time.monotonic() + self.settings.step_timeout_ms * 2 / 1000
        while self.busy():
            if time.monotonic() >= deadline:
                self.fail('O portal ficou em "Processando..." por tempo demais.')
            self.page.wait_for_timeout(250)

    def portal_down(self) -> bool:
        return self.shows(self.s["portal_fora"])

    def error_message(self) -> str | None:
        loc = self.first_visible(self.page.locator(_ERROR_CSS))
        if loc is None:
            return None
        try:
            text = re.sub(r"\s+", " ", loc.inner_text()).strip()
        except PwError:
            return None
        return text or None

    def find_field(self, labels: list[str], kind: str = "input", scope: Locator | None = None) -> Locator | None:
        root = scope or self.page
        candidates: list[Locator] = []
        for lab in labels:
            candidates += [root.get_by_label(lab, exact=True), root.get_by_placeholder(lab, exact=True)]
        for lab in labels:
            candidates += [root.get_by_label(lab), root.get_by_placeholder(lab)]
        tag = "select" if kind == "select" else "input[not(@type='hidden')]"
        for lab in labels:
            candidates.append(root.locator(f"xpath=//*[normalize-space(text())='{lab}']/following::{tag}[1]"))
        for loc in candidates:
            found = self.first_visible(loc)
            if found is not None:
                return found
        return None

    def click_named(self, names: list[str], roles: tuple[str, ...] = ("button", "link"), scope: Locator | None = None) -> bool:
        root = scope or self.page
        for name in names:
            candidates = [root.get_by_role(role, name=name, exact=True) for role in roles]  # type: ignore[arg-type]
            candidates += [root.locator(f"input[type=submit][value='{name}'], input[type=button][value='{name}']")]
            candidates += [root.get_by_role(role, name=name) for role in roles]  # type: ignore[arg-type]
            candidates += [root.get_by_text(name, exact=True)]
            for loc in candidates:
                found = self.first_visible(loc)
                if found is not None:
                    found.click()
                    return True
        return False

    def login_form(self) -> Locator | None:
        """O formulário que tem o campo de senha visível (a tela também tem um diálogo escondido de
        "Redefinir Senha", com outro campo Cpf/Cnpj)."""
        forms = self.page.locator("form").filter(has=self.page.locator("input[type=password]"))
        return self.first_visible(forms)

    def read_tables(self) -> list[_Table]:
        return [_Table(**t) for t in self.page.evaluate(_READ_TABLES_JS)]

    @staticmethod
    def col(headers: list[str], names: list[str]) -> int | None:
        wanted = [parse.norm_text(n) for n in names]
        normalized = [parse.norm_text(h) for h in headers]
        for w in wanted:
            for i, h in enumerate(normalized):
                if h == w:
                    return i
        for w in wanted:
            for i, h in enumerate(normalized):
                if h.startswith(w):
                    return i
        return None

    # ---------- 1 e 2: entrar ----------
    def login(self, cnpj: str, secret: str) -> str:
        self.go(STEP_OPEN)
        try:
            response = self.page.goto(self.settings.portal_login_url, wait_until="domcontentloaded")
        except PwError:
            self.fail("O portal da Prefeitura não abriu (fora do ar ou sem internet).")
        if response is not None and response.status >= 500:
            self.fail(f"O portal da Prefeitura está fora do ar (erro {response.status}). Tente mais tarde.")
        if self.portal_down():
            self.fail("O portal da Prefeitura está indisponível no momento. Tente mais tarde.")
        self.check_origin()

        self.go(STEP_LOGIN)
        ls = self.s["login"]
        form = self.login_form()
        if form is None:
            self.fail("Não encontrei o formulário de acesso com o campo Senha (o portal pode ter mudado).")
        assert form is not None
        doc = self.find_field(ls["documento"], scope=form) or self.first_visible(form.locator("input[type=text], input:not([type])"))
        pwd = self.first_visible(form.locator("input[type=password]"))
        if doc is None or pwd is None:
            self.fail("Não encontrei os campos CPF/CNPJ e Senha na tela de acesso (o portal pode ter mudado).")
        assert doc is not None and pwd is not None

        self.check_origin()
        doc.click()
        doc.fill("")
        doc.press_sequentially(cnpj, delay=15)
        if parse.only_alnum(doc.input_value()) != cnpj:
            doc.fill(format_cnpj(cnpj))
        if parse.only_alnum(doc.input_value()) != cnpj:
            self.fail("O campo CPF/CNPJ não aceitou o CNPJ da empresa (o portal pode ter mudado).")
        self.check_origin()
        pwd.fill(secret)
        if not (self.click_named(ls["acessar"], ("button", "link"), scope=form) or self.click_named(ls["acessar"], ("button", "link"))):
            self.fail("Não encontrei o botão Acessar.")
        self.wait_processing()

        cad, emp, ex = self.s["cadastro"], self.s["dados_empresa"], self.s["extrato"]
        state = self.wait_any(
            {
                "erro": lambda: self.shows(ls["erro_senha"]),
                "verificacao": lambda: self.shows(ls["verificacao"]) or self.visible(self.page.locator("iframe[src*=captcha], iframe[title*=reCAPTCHA]")),
                "cadastro": lambda: self.shows_title(cad["titulo"]),
                "empresa": lambda: self.shows_title(emp["titulo"]),
                "menu": lambda: self.shows(ex["menu"]),
                "mensagem": lambda: self.error_message() is not None,
                "fora": self.portal_down,
            }
        )
        if state == "mensagem":
            text = self.error_message() or ""
            plain = parse.strip_accents(text).lower()
            if _pattern(ls["erro_senha"]).search(text) or ("senha" in plain and "obrigat" not in plain):
                state = "erro"
            else:
                self.fail(f'O portal não aceitou o acesso: "{text[:160]}"')
        if state == "erro":
            self.fail("A Prefeitura recusou a senha. Troque a senha da empresa antes de buscar de novo.", PasswordRejected)
        if state == "verificacao":
            self.fail("o portal pediu uma verificação extra (CAPTCHA ou código). Conclua o acesso no computador do robô e busque de novo.", NeedsIntervention)
        if state == "fora":
            self.fail("O portal da Prefeitura está indisponível no momento. Tente mais tarde.")
        if state is None:
            self.fail("O portal não respondeu depois do botão Acessar.")
        return state

    # ---------- 3: cadastro ----------
    def choose_registration(self, job: Job, state: str) -> str:
        self.go(STEP_CADASTRO)
        chosen = ""
        if state == "cadastro" or self.shows_title(self.s["cadastro"]["titulo"]):
            chosen = self._select_row(job)
            self.wait_processing()
            if not self.wait_any({"empresa": lambda: self.shows_title(self.s["dados_empresa"]["titulo"]), "menu": lambda: self.shows(self.s["extrato"]["menu"])}):
                self.fail('Depois de "Selecionar", o portal não mostrou os dados da empresa.')
        return self._verify_company(job, chosen)

    def _select_row(self, job: Job) -> str:
        cad = self.s["cadastro"]
        table = None
        for t in self.read_tables():
            # o pedaço só com os títulos não tem linhas: vale o que tem as linhas
            if t.rows and self.col(t.headers, cad["coluna_tipo"]) is not None and self.col(t.headers, cad["coluna_documento"]) is not None:
                table = t
                break
        if table is None:
            self.fail("Não encontrei a tabela de cadastros (o portal pode ter mudado).")
        assert table is not None
        i_type = self.col(table.headers, cad["coluna_tipo"])
        i_doc = self.col(table.headers, cad["coluna_documento"])
        i_reg = self.col(table.headers, cad["coluna_inscricao"])
        assert i_type is not None and i_doc is not None
        company_kind = parse.norm_text(cad["tipo_empresa"])

        def cell(row: list[str], i: int | None) -> str:
            return row[i] if i is not None and i < len(row) else ""

        candidates = [
            (ri, row)
            for ri, row in enumerate(table.rows)
            if parse.norm_text(cell(row, i_type)) == company_kind and parse.only_alnum(cell(row, i_doc)) == job.cnpj
        ]
        if job.registration:
            matches = [(ri, row) for ri, row in candidates if parse.only_alnum(cell(row, i_reg)) == job.registration]
            if not matches:
                self.fail(
                    f"a inscrição municipal {job.registration} não aparece entre os cadastros de Empresa deste CNPJ no portal. "
                    "Confira a inscrição no cadastro da empresa.",
                    NeedsIntervention,
                )
        else:
            matches = candidates
            if not matches:
                self.fail("o portal não mostrou nenhum cadastro do tipo Empresa para este CNPJ.", NeedsIntervention)
        if len(matches) > 1:
            self.fail(
                "o portal mostrou mais de um cadastro de Empresa para este CNPJ. Informe a inscrição municipal no cadastro da empresa e busque de novo.",
                NeedsIntervention,
            )
        ri, row = matches[0]
        row_loc = self.page.locator("table").nth(table.index).locator("xpath=./tbody/tr").nth(ri + table.offset)
        picked = False
        for css in (".ui-radiobutton-box", "input[type=radio]", "[role=radio]", ".ui-chkbox-box", "input[type=checkbox]"):
            loc = self.first_visible(row_loc.locator(css))
            if loc is not None:
                loc.click()
                picked = True
                break
        if not picked:
            row_loc.click()
        if not self.click_named(self.s["cadastro"]["botao"], ("button", "link")):
            self.fail("Não encontrei o botão Selecionar.")
        return parse.only_alnum(cell(row, i_reg))

    def _verify_company(self, job: Job, chosen: str) -> str:
        emp = self.s["dados_empresa"]
        panel = self.page.evaluate(_PANEL_TEXT_JS, emp["titulo"]) or ""
        if not panel:
            panel = self.page.inner_text("body")
        found = parse.cnpjs_in(panel)
        if job.cnpj not in found:
            if found:
                self.fail(f"o portal mostrou outro CNPJ ({', '.join(format_cnpj(c) for c in sorted(found))}) nos dados da empresa.", NeedsIntervention)
            self.fail("não consegui conferir o CNPJ nos dados da empresa.", NeedsIntervention)
        shown = ""
        upper = parse.strip_accents(panel).upper()
        for label in emp["inscricao"]:
            m = re.search(re.escape(parse.strip_accents(label).upper()) + r"\s*:?\s*([0-9A-Z][0-9A-Z.\-/]*)", upper)
            if m:
                shown = parse.only_alnum(m.group(1))
                break
        expected = chosen or job.registration
        if expected and shown and shown != expected:
            self.fail(f"a inscrição nos dados da empresa ({shown}) não é a esperada ({expected}).", NeedsIntervention)
        if job.registration and not shown and not chosen:
            self.fail("não consegui conferir a inscrição municipal nos dados da empresa.", NeedsIntervention)
        return expected or shown

    # ---------- 4: extrato ----------
    def read_statement(self, job: Job) -> tuple[list[dict], bool, int]:
        self.open_statement(job)
        # A tela já abre com "todos os débitos em aberto": o robô lê tudo (sem mexer no filtro do portal)
        # e fica só com os exercícios pedidos. Uma linha sem exercício segue para o sistema decidir.
        items, complete, pages = self._read_pages()
        if job.fiscal_years:
            wanted = set(job.fiscal_years)
            items = [i for i in items if i.get("fiscal_year") is None or i["fiscal_year"] in wanted]
        return items, complete, pages

    def open_statement(self, job: Job) -> None:
        """Abre "Extrato/Guia" e confere o CNPJ no cabeçalho."""
        self.go(STEP_EXTRATO)
        ex = self.s["extrato"]
        if not self.click_named(ex["menu"], ("link", "menuitem", "button")):
            self.fail('Não encontrei o menu "Extrato/Guia".')
        self.wait_processing()
        if not self.wait_any({"ok": lambda: self.shows_title(ex["titulo"])}):
            self.fail('A tela "Visualizar débitos" não abriu.')
        self.check_origin()
        if job.cnpj not in parse.cnpjs_in(self.page.inner_text("body")):
            self.fail("o extrato aberto não mostra o CNPJ da empresa no cabeçalho.", NeedsIntervention)

    def _debts_table(self) -> _Table | None:
        needed = self.s["extrato"]["colunas_obrigatorias"]
        for t in self.read_tables():
            if not t.rows and not t.empty:
                continue  # pedaço só com os títulos (tabela "rolável" do portal)
            fields = set(parse.map_headers(t.headers).values())
            if all(self.col(t.headers, [n]) is not None for n in needed) and {"tax_name", "total"} <= fields:
                return t
        return None

    def _next_button(self) -> Locator | None:
        page = self.page
        candidates = [page.locator(".ui-paginator-next:not(.ui-state-disabled)")]
        for name in self.s["extrato"]["proxima"]:
            candidates += [page.get_by_role("link", name=name, exact=True), page.get_by_role("button", name=name, exact=True)]
        for loc in candidates:
            el = self.first_visible(loc)
            if el is None:
                continue
            disabled = el.evaluate(
                "e => e.disabled === true || e.getAttribute('aria-disabled') === 'true' || /disabled/i.test(e.className || '')"
            )
            if not disabled:
                return el
        return None

    def _read_pages(self) -> tuple[list[dict], bool, int]:
        ex = self.s["extrato"]
        items: list[dict] = []
        seen: set[tuple] = set()
        for page_no in range(1, MAX_PAGES + 1):
            state = self.wait_any({"tabela": lambda: self._debts_table() is not None, "vazio": lambda: self.shows(ex["vazio"])})
            if state is None:
                self.fail("Não encontrei a tabela de débitos (o portal pode ter mudado).")
            table = self._debts_table()
            if table is None:
                return items, True, page_no  # consulta válida sem débitos
            mapping = parse.map_headers(table.headers)
            signature = tuple(tuple(r) for r in table.rows)
            if signature in seen:
                break
            seen.add(signature)
            for row in table.rows:
                if not any(c.strip() for c in row) or (row and parse.norm_text(row[0]).startswith("TOTAL")):
                    continue
                if len(row) == 1 and self.shows(ex["vazio"]):
                    continue
                item = parse.row_to_item(mapping, row)
                if item:
                    items.append(item)
            nxt = self._next_button()
            if nxt is None:
                return items, True, page_no
            nxt.click()
            self.wait_processing()
            changed = self.wait_any(
                {"mudou": lambda: (t := self._debts_table()) is not None and tuple(tuple(r) for r in t.rows) != signature}
            )
            if changed is None:
                self.fail("A próxima página do extrato não carregou.")
        return items, False, MAX_PAGES


def run_flow(
    pw: Playwright,
    settings: Settings,
    report: Callable[[str], None],
    work: Callable[[Portal], "T"],
    *,
    visible: bool = False,
    sel: dict | None = None,
    context_hook: Callable | None = None,
    accept_downloads: bool = False,
) -> "T":
    """Abre um navegador novo e anônimo (sem perfil, cookies nem downloads de outra empresa), roda `work` e fecha
    tudo no fim, mesmo com erro ou cancelamento. Levanta PortalError (e subclasses) ou Cancelled."""
    sel = sel or selectors_module.load()
    browser = pw.chromium.launch(headless=not visible)
    context = None
    portal: Portal | None = None
    try:
        context = browser.new_context(
            locale="pt-BR",
            timezone_id="America/Fortaleza",
            accept_downloads=accept_downloads,
            service_workers="block",
            viewport={"width": 1366, "height": 900},
        )
        if context_hook:
            context_hook(context)
        page = context.new_page()
        page.set_default_timeout(settings.step_timeout_ms)
        portal = Portal(page, settings, sel, report)
        return work(portal)
    except PwTimeout as exc:
        raise PortalError("A tela do portal demorou demais para responder (o portal pode ter mudado).", portal.step if portal else None) from exc
    except PwError as exc:
        raise PortalError("O navegador perdeu a conexão com o portal.", portal.step if portal else None) from exc
    finally:
        if context is not None:
            try:
                context.close()
            except PwError:
                pass
        try:
            browser.close()
        except PwError:
            pass


def run_search(
    pw: Playwright,
    settings: Settings,
    job: Job,
    secret: str,
    report: Callable[[str], None],
    *,
    visible: bool = False,
    sel: dict | None = None,
    context_hook: Callable | None = None,
) -> SearchResult:
    """Busca o extrato de uma empresa. Levanta PortalError (e subclasses) ou Cancelled."""

    def work(portal: Portal) -> SearchResult:
        state = portal.login(job.cnpj, secret)
        registration = portal.choose_registration(job, state)
        items, complete, pages = portal.read_statement(job)
        message = "Sem débitos no extrato" if not items and complete else None
        return SearchResult(registration=registration, items=items, complete=complete, message=message, pages=pages)

    return run_flow(pw, settings, report, work, visible=visible, sel=sel, context_hook=context_hook)
