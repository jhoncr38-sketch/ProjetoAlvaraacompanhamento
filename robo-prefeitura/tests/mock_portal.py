"""Portal THE 4 simulado (dados fictícios), servido pelo próprio Playwright num endereço que não existe (.invalid).

A estrutura imita a do portal real, como a calibragem de 19/12/2026 mostrou:
- tela de acesso com um diálogo escondido de "Redefinir Senha" (outro campo Cpf/Cnpj) antes do formulário;
  o rótulo "Senha" não está ligado ao campo; "Acessar" é um link;
- aviso "Processando..." (SweetAlert) que fica na página, só transparente, depois de usado;
- tabelas PrimeFaces "roláveis": um pedaço só com os títulos, outro com títulos repetidos e as linhas,
  e um rodapé vazio; seleção por um quadradinho (rádio ou caixa) desenhado por cima do campo escondido;
- menu lateral com "Selecionar cadastro" e "Extrato/Guia" (mesmas palavras dos títulos, noutra caixa);
- extrato com filtro "Exercício" (sem rótulo, só dica no campo), paginação e quadro de totais.

Cada contexto do navegador ganha uma sessão nova: assim os testes provam que uma empresa não reaproveita o
login da outra.
"""

from __future__ import annotations

import html
from dataclasses import dataclass, field
from urllib.parse import parse_qs, urlparse

BASE = "https://portal-teste.invalid"
LOGIN = f"{BASE}/portal-web/paginas/login/"
LOGIN_POST = "/portal-web/paginas/login/index.jsf"
SELECAO = "/portal-web/paginas/selecaocadastro/selecaocadastro.jsf"
INICIO = "/portal-web/paginas/login/bemVindo.jsf"
EXTRATO = "/portal-web/paginas/extratodebito/extratodebito.jsf"
EMITIR = "/portal-web/paginas/extratodebito/emitir.jsf"

DOC_FIELD = "formLogin:j_idt51:idInputMaskCpfCnpj:inputText"
YEAR_FIELD = "formExtratoDebito:j_idt47"
RADIO = "formSelecao:cadastroDataTable_radio"


def fmt_cnpj(c: str) -> str:
    return f"{c[:2]}.{c[2:5]}.{c[5:8]}/{c[8:12]}-{c[12:]}"


@dataclass
class Row:
    tributo: str
    exercicio: int
    parcela: str
    cod: str
    venc: str
    lancado: str
    atualizado: str
    jur: str
    total: str
    atraso: str = ""
    situacao: str = ""


@dataclass
class Cadastro:
    tipo: str
    doc: str
    inscricao: str
    nome: str = "EMPRESA FICTICIA LTDA"


CSS = """
.ui-helper-hidden-accessible{border:0;clip:rect(0 0 0 0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;width:1px}
.ui-radiobutton-box,.ui-chkbox-box{display:inline-block;width:16px;height:16px;border:1px solid #888;cursor:pointer}
.swal-overlay{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:10000;pointer-events:none;opacity:0}
.swal-overlay--show-modal{opacity:1;pointer-events:auto}
.swal-modal{width:300px;margin:100px auto;background:#fff;opacity:0}
.swal-overlay--show-modal .swal-modal{opacity:1}
.dialogo{display:none}
"""

SCRIPT = """
function showMessageProcess(){document.querySelector('.swal-overlay').classList.add('swal-overlay--show-modal');}
function mascaraCnpj(el){
  var d=el.value.replace(/\\D/g,'').slice(0,14), o='';
  for (var i=0;i<d.length;i++){ if(i==2||i==5) o+='.'; if(i==8) o+='/'; if(i==12) o+='-'; o+=d[i]; }
  el.value=o;
}
function marcar(box){
  var input=box.parentNode.querySelector('input'); input.checked=true;
  box.closest('tr').setAttribute('aria-selected','true');
}
"""

# O aviso "Processando..." fica na página depois de usado (como no portal real): transparente, não some.
SWAL = (
    "<div class='swal-overlay' tabindex='-1'><div class='swal-modal' role='dialog'>"
    "<div class='swal-title'>Processando...</div><div class='swal-text'>Aguarde Término do Processamento</div>"
    "<button class='swal-button'>Processando...</button></div></div>"
)


def menu(full: bool = True) -> str:
    items = ["<a class='nav-link' href='" + INICIO + "'><i></i><br><span class='label-link'>Voltar para Início</span></a>"]
    items.append("<a class='nav-link' href='" + SELECAO + "'><i></i><br> <span class='label-link'>Selecionar cadastro</span></a>")
    if full:
        items.append("<a class='nav-link' href='" + EXTRATO + "'><i></i><br> <span class='label-link'>Extrato/Guia</span></a>")
        items.append("<a class='nav-link' href='#'><i></i><br> <span class='label-link'>Extrato de pagamento</span></a>")
        items.append("<a class='nav-link' href='#'><i></i><br> <span class='label-link'>Parcelamento</span></a>")
    return (
        "<nav id='navegacao-principal'><a href='#'>Início</a> <a href='#'>Legislação</a> <a href='#'>Ajuda</a> "
        "<span>USUARIO FICTICIO</span> <a href='#'>Meus dados</a> <a href='#'>Alterar senha</a> <a href='#'>Sair</a></nav>"
        "<ul class='nav flex-column'>" + "".join(f"<li class='nav-item'>{i}</li>" for i in items) + "</ul>"
    )


def datatable(table_id: str, headers: list[str], body_rows: str, paginator: str) -> str:
    """Tabela PrimeFaces rolável: títulos num pedaço, títulos repetidos + linhas noutro, rodapé vazio."""
    head = "".join(
        f"<th class='ui-state-default' role='columnheader' aria-label='{html.escape(h)}'><span class='ui-column-title'>{h}</span></th>"
        for h in headers
    )
    return (
        f"<div id='{table_id}' class='ui-datatable ui-widget ui-datatable-scrollable'>"
        f"<div class='ui-datatable-scrollable-header'><div class='ui-datatable-scrollable-header-box'>"
        f"<table role='grid'><thead id='{table_id}_head'><tr role='row'>{head}</tr></thead></table></div></div>"
        f"<div class='ui-datatable-scrollable-body'><table role='grid'>"
        f"<thead class='ui-datatable-scrollable-theadclone'><tr role='row'>{head}</tr></thead>"
        f"<tbody id='{table_id}_data' class='ui-datatable-data ui-widget-content'>{body_rows}</tbody></table></div>"
        f"<div class='ui-datatable-scrollable-footer'><div class='ui-datatable-scrollable-footer-box'><table role='grid'></table></div></div>"
        f"{paginator}</div>"
    )


def paginator(current: int, pages: int, link) -> str:
    def nav(cls: str, label: str, target: int | None) -> str:
        if target is None:
            return f"<a href='#' class='{cls} ui-state-default ui-corner-all ui-state-disabled' aria-label='{label}' tabindex='-1'><span class='ui-icon'>{label[0]}</span></a>"
        return f"<a href='{link(target)}' class='{cls} ui-state-default ui-corner-all' aria-label='{label}'><span class='ui-icon'>{label[0]}</span></a>"

    nums = "".join(
        f"<a class='ui-paginator-page ui-state-default{' ui-state-active' if p == current else ''}' href='{link(p)}' aria-label='Page {p}'>{p}</a>"
        for p in range(1, pages + 1)
    )
    return (
        "<div class='ui-paginator ui-paginator-bottom' role='navigation' aria-label='Pagination'>"
        f"<span class='ui-paginator-current'>({current} de {pages})</span>"
        + nav("ui-paginator-first", "First Page", 1 if current > 1 else None)
        + nav("ui-paginator-prev", "Previous Page", current - 1 if current > 1 else None)
        + f"<span class='ui-paginator-pages'>{nums}</span>"
        + nav("ui-paginator-next", "Next Page", current + 1 if current < pages else None)
        + nav("ui-paginator-last", "Last Page", pages if current < pages else None)
        + "<label class='ui-paginator-rpp-label ui-helper-hidden-accessible'>Rows Per Page</label>"
        "<select class='ui-paginator-rpp-options'><option value='5'>5</option><option value='10'>10</option>"
        "<option value='100' selected>100</option></select></div>"
    )


@dataclass
class MockPortal:
    cnpj: str = "11222333000181"
    password: str = "senha-ficticia"
    cadastros: list[Cadastro] = field(default_factory=list)
    rows: list[Row] = field(default_factory=list)
    page_size: int = 2
    down: bool = False
    captcha: bool = False
    login_error: str = "Usuário ou senha inválidos."
    empty_message: str = "Nenhum registro encontrado."
    fake_login_url: str | None = None  # página falsa com os mesmos campos, noutro endereço
    dados_cnpj: str | None = None  # CNPJ mostrado em "Dados Empresa" (para testar divergência)
    logins: int = 0
    password_posts: int = 0
    actions: int = 0  # cliques em "Emitir Guia" / "Extrato Débito": o robô nunca pode fazer

    def install(self, context) -> None:
        session: dict = {"logged": False, "selected": None}
        context.route(f"{BASE}/**", lambda route, request: self.handle(route, request, session))
        if self.fake_login_url:
            # Página falsa com os mesmos campos: o robô não pode entregar a senha para ela.
            other = urlparse(self.fake_login_url)
            context.route(f"{other.scheme}://{other.hostname}/**", self.handle_fake)

    def handle_fake(self, route, request) -> None:
        if request.method == "POST" and "password" in (request.post_data or ""):
            self.password_posts += 1
        route.fulfill(status=200, content_type="text/html; charset=utf-8", body=self.login_page())

    # ---------- páginas ----------
    @staticmethod
    def page(body: str) -> str:
        return (
            "<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'><title>Portal THE 4</title>"
            f"<style>{CSS}</style><script>{SCRIPT}</script></head><body><div id='top-bar'></div>"
            + body
            + "<footer><p>Utilize o Portal de Negociação e acesse o serviço on-line da Prefeitura.</p></footer>"
            + SWAL
            + "</body></html>"
        )

    def login_page(self, error: str = "") -> str:
        msg = (
            "<div class='ui-messages ui-widget'><div class='ui-messages-error ui-corner-all'><ul><li>"
            f"<span class='ui-messages-error-summary'>{html.escape(error)}</span></li></ul></div></div>"
            if error
            else ""
        )
        return self.page(
            "<nav><a href='#'>Início</a> <a href='#'>Legislação</a> <a href='#'>Solicitar Acesso</a> <a href='#'>Ajuda</a></nav>"
            # Diálogo escondido de "Redefinir Senha", ANTES do formulário de acesso (como no portal real).
            "<div class='dialogo' id='dialogRedefinicaoSenha'><span>Redefinição Senha</span>"
            "<form id='frmDialogRedefinicaoSenha' method='post' action='#'>"
            "<label class='control-label' for='inputLogin2'>Cpf/Cnpj</label>"
            "<input name='frmDialogRedefinicaoSenha:inputLogin2' id='inputLogin2' type='text' class='form-control'>"
            "<button type='button'>Cancelar</button><button type='button'>Confirmar</button></form></div>"
            "<h4>Acesso</h4><p>Utilize os dados enviados por e-mail</p>"
            f"<form id='formLogin' name='formLogin' method='post' action='{LOGIN_POST}'>"
            f"<div id='formLogin:j_idt46' class='messageheader'>{msg}</div>"
            f"<label for='{DOC_FIELD}'>CPF/CNPJ<span class='ui-outputlabel-rfi'>*</span></label><br>"
            f"<input id='{DOC_FIELD}' name='{DOC_FIELD}' type='text' maxlength='18' placeholder='' oninput='mascaraCnpj(this)'>"
            "<label for='password'>Senha</label>"
            "<input id='formLogin:password' name='formLogin:password' type='password'>"
            "<a id='formLogin:buttonLogin' href='#' class='ui-commandlink btn btn-primary' "
            "onclick=\"showMessageProcess(true);document.getElementById('formLogin').submit();return false;\">Acessar</a>"
            "</form><br><a href='#' class='card-link'>Esqueceu a senha?</a>"
            "<h4>Acesso Gov.br</h4><a class='btn btn-info' href='#'>Acesso Gov.br</a>"
        )

    def select_page(self) -> str:
        rows = "".join(
            f"<tr data-ri='{i}' class='ui-widget-content ui-datatable-selectable' role='row' aria-selected='false'>"
            "<td role='gridcell' class='ui-selection-column'><div class='ui-radiobutton ui-widget'>"
            f"<div class='ui-helper-hidden-accessible'><input type='radio' name='{RADIO}' value='{i}'></div>"
            "<div class='ui-radiobutton-box ui-widget ui-corner-all ui-state-default' onclick='marcar(this)'></div></div></td>"
            f"<td role='gridcell'>{c.tipo}</td><td role='gridcell'>{fmt_cnpj(c.doc)}</td><td role='gridcell'>{c.inscricao or ' '}</td>"
            f"<td role='gridcell'>{html.escape(c.nome)}</td><td role='gridcell'>RUA FICTICIA 100 TERESINA/PI</td>"
            f"<td role='gridcell'>{c.tipo}</td><td role='gridcell'>Ativa</td></tr>"
            for i, c in enumerate(self.cadastros)
        )
        headers = ["Selecione", "Cadastro", "CPF/CNPJ", "Insc. municipal", "Nome/Razão social", "Endereço", "Vínculo cadastral", "Situação"]
        return self.page(
            menu(full=False)
            + "<h1 class='titulo-principal'>SELECIONAR CADASTRO\n\t\t</h1>"
            "<p class='descritivo'>Se na relação abaixo não constar imóvel/empresa de sua propriedade realizar atualização cadastral.</p>"
            f"<form id='formSelecao' method='post' action='{SELECAO}'>"
            "<select id='formSelecao:vinculoCadastro' name='formSelecao:vinculoCadastro'><option value='' selected>Cadastro</option>"
            "<option value='EMPRESA'>Empresa</option><option value='PESSOA'>Pessoa</option></select>"
            "<button type='button' class='ui-button'><span class='ui-button-text'>Pesquisar</span></button>"
            + datatable("formSelecao:cadastroDataTable", headers, rows, paginator(1, 1, lambda p: "#"))
            + "<button type='submit' class='ui-button btn btn-success' onclick='showMessageProcess(true)'>"
            "<span class='ui-button-text'>Selecionar</span></button></form>"
        )

    def home_page(self, cad: Cadastro) -> str:
        shown = self.dados_cnpj or cad.doc
        return self.page(
            menu()
            + "<div class='panel'><div class='panel-heading'><strong> <i class='fa fa-star-o fa-fw'></i> Dados Empresa\n</strong>"
            "<span class='pull-right'><span class='dashboard-toggle-icon'>Ocultar</span></span></div>"
            "<div class='panel-body'><div class='list-group'>"
            f"<div class='list-group-item'>Inscrição municipal: {cad.inscricao}<br> Vínculo: Empresa</div>"
            f"<div class='list-group-item'>{fmt_cnpj(shown)} <br>{html.escape(cad.nome)}</div>"
            "<div class='list-group-item'>Endereço: RUA FICTICIA 100 <br> TERESINA/PI</div></div></div></div>"
            "<div class='panel'><strong>Débitos</strong><p>Vencidos: R$ 750,31</p><p>A vencer: R$ 520,00</p></div>"
        )

    def extrato_page(self, cad: Cadastro, year: str, page_no: int) -> str:
        rows = [r for r in self.rows if not year or str(r.exercicio) == year]
        pages = max(1, -(-len(rows) // self.page_size))
        start = (page_no - 1) * self.page_size
        shown = rows[start : start + self.page_size]
        headers = ["", "Tributo", "Exercício", "Parcela", "Cód. Lacto", "Vencimento", "Vlr Lançado", "Vlr Atualizado",
                   "Jur/Mul/Desc", "Total", "Atraso (dias)", "Situação*", "Nº Auto de Infração"]
        body = "".join(
            f"<tr data-ri='{i}' class='ui-widget-content ui-datatable-selectable' role='row' aria-selected='false'>"
            "<td role='gridcell' class='ui-selection-column'><div class='ui-chkbox ui-widget'>"
            "<div class='ui-helper-hidden-accessible'><input type='checkbox'></div>"
            "<div class='ui-chkbox-box ui-widget ui-corner-all ui-state-default' onclick='marcar(this)'></div></div></td>"
            f"<td role='gridcell'>{r.tributo}</td><td role='gridcell'>{r.exercicio}</td><td role='gridcell'><span>{r.parcela}</span></td>"
            f"<td role='gridcell'>{r.cod}</td><td role='gridcell'>{r.venc}</td><td role='gridcell'>{r.lancado}</td>"
            f"<td role='gridcell'>{r.atualizado}</td><td role='gridcell'>{r.jur}</td><td role='gridcell'>{r.total}</td>"
            f"<td role='gridcell'>{r.atraso}</td><td role='gridcell'>{r.situacao or ' '}</td><td role='gridcell'></td></tr>"
            for i, r in enumerate(shown)
        )
        if not rows:
            body = f"<tr class='ui-widget-content ui-datatable-empty-message'><td colspan='13'>{html.escape(self.empty_message)}</td></tr>"
        link = lambda p: f"{EXTRATO}?exercicio={year}&pagina={p}"  # noqa: E731
        total = sum(float(r.total.replace(".", "").replace(",", ".")) for r in rows)
        resumo = (
            "<div id='formExtratoDebito:dataTableParcelasSelecionadas' class='ui-datatable ui-widget'><div class='ui-datatable-tablewrapper'>"
            "<table role='grid'><thead><tr><th></th><th>Vlr Lançado</th><th>Vlr Atualizado</th><th>Jur/Mul/Desc </th>"
            "<th>Honorário</th><th>Total</th></tr></thead><tbody>"
            f"<tr><td>Total: {len(rows)} débitos / Qtd Guias: 1 / Vlr Emolumento: 3,88</td><td>0,00</td><td>0,00</td><td>0,00</td><td>0,00</td>"
            f"<td>{total:.2f}</td></tr>"
            "<tr><td>Selecionado: 0 débitos / Qtd Guias: 0 / Vlr Emolumento: 0,00</td><td>0,00</td><td>0,00</td><td>0,00</td><td>0,00</td><td>0,00</td></tr>"
            "</tbody></table></div></div>"
        )
        return self.page(
            menu()
            + f"<h6 class='card-subtitle'>Empresa {cad.inscricao}\n{html.escape(cad.nome)}\n{fmt_cnpj(cad.doc)}</h6>"
            "<h1 class='titulo-principal'>VISUALIZAR DÉBITOS\n\t\t</h1><p class='descritivo'>Veja aqui todos os débitos em aberto.</p>"
            f"<form id='formExtratoDebito' method='post' action='{EXTRATO}'>"
            f"<input name='{YEAR_FIELD}' maxlength='4' type='number' title='Exercício' placeholder='Exercício' value='{year}'>"
            "<input name='formExtratoDebito:j_idt49' type='number' title='Número auto infração' placeholder='N Auto Infração'>"
            "<input name='formExtratoDebito:j_idt51' type='number' title='Lançamento' placeholder='Lançamento'>"
            "<button type='submit' title='Pesquisar' class='ui-button' onclick='showMessageProcess(true)'><span class='ui-button-text'>Pesquisar</span></button>"
            + datatable("formExtratoDebito:idDtParcelaCalculada", headers, body, paginator(page_no, pages, link))
            + resumo
            + "<p>*LEGENDA SITUAÇÃO: S - DEBITO SUSPENSO | P - DEBITO PARCELADO | D - DEBITO INSCRITO DIVIDA ATIVA</p>"
            f"<a href='{INICIO}'>Voltar</a></form>"
            f"<form method='post' action='{EMITIR}'><button type='submit'>Emitir Guia</button><button type='submit'>Extrato Débito</button></form>"
        )

    # ---------- roteamento ----------
    def handle(self, route, request, session: dict) -> None:
        url = urlparse(request.url)
        path = url.path
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        form = {k: v[0] for k, v in parse_qs(request.post_data or "", keep_blank_values=True).items()} if request.method == "POST" else {}

        def send(body: str, status: int = 200) -> None:
            route.fulfill(status=status, content_type="text/html; charset=utf-8", body=body)

        if self.down:
            return send(self.page("<h1>Serviço temporariamente indisponível</h1>"), 503)
        if path.startswith("/portal-web/paginas/login") and not path.endswith("bemVindo.jsf"):
            if request.method == "GET":
                return send(self.login_page())
            self.logins += 1
            if form.get("formLogin:password"):
                self.password_posts += 1
            if self.captcha:
                return send(self.page("<p>Confirme que você não é um robô:</p><div class='captcha'>Não sou um robô</div>"))
            doc = "".join(ch for ch in form.get(DOC_FIELD, "") if ch.isalnum()).upper()
            if doc != self.cnpj or form.get("formLogin:password") != self.password:
                return send(self.login_page(self.login_error))
            session["logged"] = True
            mine = [c for c in self.cadastros if c.doc == self.cnpj]
            if len(mine) == 1:
                session["selected"] = mine[0]
                return send(self.home_page(mine[0]))
            return send(self.select_page())
        if not session["logged"]:
            return send(self.login_page("Sessão expirada. Entre de novo."))
        if path == SELECAO:
            if request.method == "POST" and form.get(RADIO, "").isdigit():
                session["selected"] = self.cadastros[int(form[RADIO])]
                return send(self.home_page(session["selected"]))
            return send(self.select_page())
        if path == INICIO and session["selected"]:
            return send(self.home_page(session["selected"]))
        if path == EMITIR:
            self.actions += 1
            return send(self.page("<p>Data do cálculo deve ser um dia útil.</p>"))
        if path == EXTRATO and session["selected"]:
            year = form.get(YEAR_FIELD, query.get("exercicio", "")).strip()
            return send(self.extrato_page(session["selected"], year, int(query.get("pagina", "1"))))
        return send(self.page("<h1>Não encontrado</h1>"), 404)
