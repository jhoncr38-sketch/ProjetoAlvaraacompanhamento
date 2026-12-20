"""Portal THE 4 simulado (dados fictícios), servido pelo próprio Playwright num endereço que não existe (.invalid).

A estrutura imita a do portal real, como a calibragem de 19/12/2026 mostrou:
- tela de acesso com um diálogo escondido de "Redefinir Senha" (outro campo Cpf/Cnpj) antes do formulário;
  o rótulo "Senha" não está ligado ao campo; "Acessar" é um link;
- aviso "Processando..." (SweetAlert) que fica na página, só transparente, depois de usado;
- tabelas PrimeFaces "roláveis": um pedaço só com os títulos, outro com títulos repetidos e as linhas,
  e um rodapé vazio; seleção por um quadradinho (rádio ou caixa) desenhado por cima do campo escondido;
- menu lateral com "Selecionar cadastro" e "Extrato/Guia" (mesmas palavras dos títulos, noutra caixa);
- extrato com filtro "Exercício" (sem rótulo, só dica no campo), paginação e quadro de totais; a linha
  "Selecionado: N débitos / Qtd Guias / Vlr Emolumento" só aparece com alguma linha marcada;
- "Emitir Guia" (pedido em segundo plano) e, no fim, um botão escondido de download que devolve o PDF;
  ao lado, "Extrato Débito", que o robô nunca pode clicar.

Cada contexto do navegador ganha uma sessão nova: assim os testes provam que uma empresa não reaproveita o
login da outra.
"""

from __future__ import annotations

import html
import json
from dataclasses import dataclass, field
from urllib.parse import parse_qs, urlparse

BASE = "https://portal-teste.invalid"
LOGIN = f"{BASE}/portal-web/paginas/login/"
LOGIN_POST = "/portal-web/paginas/login/index.jsf"
SELECAO = "/portal-web/paginas/selecaocadastro/selecaocadastro.jsf"
INICIO = "/portal-web/paginas/login/bemVindo.jsf"
EXTRATO = "/portal-web/paginas/extratodebito/extratodebito.jsf"
EMITIR = "/portal-web/paginas/extratodebito/emitir.jsf"
EXTRATO_DEBITO = "/portal-web/paginas/extratodebito/extrato-debito.jsf"
DOWNLOAD = "/portal-web/paginas/extratodebito/download.jsf"
GUIA_PDF = "/portal-web/paginas/extratodebito/guia.pdf"

DOC_FIELD = "formLogin:j_idt51:idInputMaskCpfCnpj:inputText"
YEAR_FIELD = "formExtratoDebito:j_idt47"
RADIO = "formSelecao:cadastroDataTable_radio"


def make_pdf(lines: list[str]) -> bytes:
    """PDF mínimo e válido (uma página, texto simples), para os testes da guia."""

    def esc(s: str) -> str:
        return s.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")

    content = "BT /F1 10 Tf 50 800 Td 14 TL " + " ".join(f"({esc(line)}) Tj T*" for line in lines) + " ET"
    data = content.encode("latin-1")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(data)).encode() + b" >>\nstream\n" + data + b"\nendstream",
    ]
    out = b"%PDF-1.4\n"
    offsets = []
    for i, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out += f"{i} 0 obj\n".encode() + obj + b"\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
    for off in offsets:
        out += f"{off:010d} 00000 n \n".encode()
    out += f"trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
    return out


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

SCRIPT = r"""
function showMessageProcess(){document.querySelector('.swal-overlay').classList.add('swal-overlay--show-modal');}
function mascaraCnpj(el){
  var d=el.value.replace(/\D/g,'').slice(0,14), o='';
  for (var i=0;i<d.length;i++){ if(i==2||i==5) o+='.'; if(i==8) o+='/'; if(i==12) o+='-'; o+=d[i]; }
  el.value=o;
}
function marcar(box){
  var input=box.parentNode.querySelector('input'); input.checked=true;
  box.closest('tr').setAttribute('aria-selected','true');
}
function moeda(v){ return v.toFixed(2).replace('.',',').replace(/\B(?=(\d{3})+(?!\d))/g,'.'); }
function numero(s){ return parseFloat(s.replace(/\./g,'').replace(',','.')) || 0; }
function marcarDebito(box){
  var tr=box.closest('tr'), input=box.parentNode.querySelector('input');
  var on=!input.checked; input.checked=on;
  tr.setAttribute('aria-selected', on?'true':'false'); tr.classList.toggle('ui-state-highlight', on);
  box.classList.toggle('ui-state-active', on);
  atualizarResumo();
}
function atualizarResumo(){
  var rows=[...document.querySelectorAll('#debitos tbody tr[aria-selected=true]')];
  var body=document.querySelector('#resumo tbody'), old=document.getElementById('linhaSelecionado');
  if (old) old.remove();
  if (!rows.length) return;
  var upd=0, tot=0; rows.forEach(function(r){ upd+=numero(r.dataset.atualizado); tot+=numero(r.dataset.total); });
  var emol=window.EMOLUMENTO||0, extra=window.TOTAL_COM_EMOLUMENTO?emol:0;
  var tr=document.createElement('tr'); tr.id='linhaSelecionado'; tr.setAttribute('data-ri','1');
  tr.innerHTML='<td> <strong>Selecionado: </strong>'+rows.length+' débitos / Qtd Guias: 1 / Vlr Emolumento: '+moeda(emol)+'</td>'
    +'<td>'+moeda(upd)+'</td><td>'+moeda(upd)+'</td><td>0,00</td><td>0,00</td><td>'+moeda(tot+extra+(window.DESVIO||0))+'</td>';
  body.appendChild(tr);
}
function toast(msg){
  var c=document.getElementById('toast-container');
  if(!c){ c=document.createElement('div'); c.id='toast-container'; c.className='toast-top-full-width'; document.body.appendChild(c); }
  c.innerHTML='<div class="toast toast-error" aria-live="assertive"><div class="toast-message">'+msg+'<br></div></div>';
}
function emitirGuia(){
  showMessageProcess(true);
  var codes=[...document.querySelectorAll('#debitos tbody tr[aria-selected=true]')].map(function(r){return r.dataset.cod+'/'+r.dataset.parcela;});
  fetch(window.URL_EMITIR,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({codes:codes})})
    .then(function(r){return r.json();}).then(function(res){
      document.querySelector('.swal-overlay').classList.remove('swal-overlay--show-modal');
      if (res.toast) toast(res.toast);
      if (res.info) document.getElementById('msgSelecao').innerHTML='<div class="ui-messages ui-widget"><div class="ui-messages-info"><span>'+res.info+'</span></div></div>';
      if (res.download) setTimeout(function(){ document.getElementById('btnDownloadArquivo').click(); }, res.atraso||0);
      if (res.popup) window.open(res.popup, '_blank');
    });
  return false;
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
    actions: int = 0  # cliques em "Emitir Guia" / "Extrato Débito" (a busca e a prévia nunca podem fazer)
    # Emissão: o que o portal faz depois de "Emitir Guia": download | popup | dia_util | nada | html | download_tarde
    emit_mode: str = "dia_util"
    emolument: str = "3,88"
    total_with_emolument: bool = False
    summary_offset: float = 0.0  # desvio no total do resumo (para testar resumo que não bate)
    preselected: int = 0  # quantas linhas já abrem marcadas (não deveria acontecer)
    emissions: list = field(default_factory=list)  # lançamentos enviados em cada "Emitir Guia"
    extrato_debito: int = 0
    pdf_text: str | None = None  # texto do PDF (padrão: CNPJ, inscrição, códigos e total)
    # Extrato oficial ("Extrato Débito"): nao_esperado (a guia e a busca nunca clicam) | download | inline | toast | html | nada
    statement_mode: str = "nao_esperado"
    statement_posts: list = field(default_factory=list)  # o que veio no formulário a cada "Extrato Débito"
    statement_text: str | None = None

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

        def line(i: int, r: Row) -> str:
            on = i < self.preselected
            return (
                f"<tr data-ri='{i}' data-cod='{r.cod}' data-parcela='{r.parcela}' data-atualizado='{r.atualizado}' data-total='{r.total}' "
                f"class='ui-widget-content ui-datatable-selectable{' ui-state-highlight' if on else ''}' role='row' aria-selected='{'true' if on else 'false'}'>"
                "<td role='gridcell' class='ui-selection-column ui-column-unselectable'><div class='ui-chkbox ui-widget'>"
                f"<div class=''><input type='checkbox' name='formExtratoDebito:idDtParcelaCalculada_checkbox'{' checked' if on else ''}></div>"
                f"<div class='ui-chkbox-box ui-widget ui-corner-all ui-state-default{' ui-state-active' if on else ''}' onclick='marcarDebito(this)'></div></div></td>"
                f"<td role='gridcell'>{r.tributo}</td><td role='gridcell'>{r.exercicio}</td><td role='gridcell'><span>{r.parcela}</span></td>"
                f"<td role='gridcell'>{r.cod}</td><td role='gridcell'>{r.venc}</td><td role='gridcell'>{r.lancado}</td>"
                f"<td role='gridcell'>{r.atualizado}</td><td role='gridcell'>{r.jur}</td><td role='gridcell'>{r.total}</td>"
                f"<td role='gridcell'>{r.atraso}</td><td role='gridcell'>{r.situacao or ' '}</td><td role='gridcell'></td></tr>"
            )

        body = "".join(line(i, r) for i, r in enumerate(shown))
        if not rows:
            body = f"<tr class='ui-widget-content ui-datatable-empty-message'><td colspan='13'>{html.escape(self.empty_message)}</td></tr>"
        link = lambda p: f"{EXTRATO}?exercicio={year}&pagina={p}"  # noqa: E731
        total = sum(float(r.total.replace(".", "").replace(",", ".")) for r in rows)
        # Como no portal real: sem nada marcado, o quadro só tem a linha "Total"; "Selecionado" aparece ao marcar.
        resumo = (
            "<div id='resumo'><div id='formExtratoDebito:dataTableParcelasSelecionadas' class='ui-datatable ui-widget'><div class='ui-datatable-tablewrapper'>"
            "<table role='grid'><thead><tr><th></th><th>Vlr Lançado</th><th>Vlr Atualizado</th><th>Jur/Mul/Desc </th>"
            "<th>Honorário</th><th>Total</th></tr></thead><tbody>"
            f"<tr data-ri='0'><td>Total: {len(rows)} débitos / Qtd Guias: 1 / Vlr Emolumento: {self.emolument}</td><td>0,00</td><td>0,00</td><td>0,00</td><td>0,00</td>"
            f"<td>{total:.2f}</td></tr>"
            "</tbody></table></div></div></div>"
        )
        config = (
            f"<script>window.URL_EMITIR={json.dumps(EMITIR)};window.EMOLUMENTO={float(self.emolument.replace(',', '.'))};"
            f"window.TOTAL_COM_EMOLUMENTO={'true' if self.total_with_emolument else 'false'};window.DESVIO={self.summary_offset};"
            "document.addEventListener('DOMContentLoaded', atualizarResumo);</script>"
        )
        return self.page(
            config
            + menu()
            + f"<h6 class='card-subtitle'>Empresa {cad.inscricao}\n{html.escape(cad.nome)}\n{fmt_cnpj(cad.doc)}</h6>"
            "<h1 class='titulo-principal'>VISUALIZAR DÉBITOS\n\t\t</h1><p class='descritivo'>Veja aqui todos os débitos em aberto.</p>"
            f"<form id='formExtratoDebito' method='post' action='{EXTRATO}'>"
            "<div id='msgSelecao' class='messageheader'></div>"
            f"<input name='{YEAR_FIELD}' maxlength='4' type='number' title='Exercício' placeholder='Exercício' value='{year}'>"
            "<input name='formExtratoDebito:j_idt49' type='number' title='Número auto infração' placeholder='N Auto Infração'>"
            "<input name='formExtratoDebito:j_idt51' type='number' title='Lançamento' placeholder='Lançamento'>"
            "<button type='submit' title='Pesquisar' class='ui-button' onclick='showMessageProcess(true)'><span class='ui-button-text'>Pesquisar</span></button>"
            + "<div id='debitos'>" + datatable("formExtratoDebito:idDtParcelaCalculada", headers, body, paginator(page_no, pages, link)) + "</div>"
            + resumo
            + "<p>*LEGENDA SITUAÇÃO: S - DEBITO SUSPENSO | P - DEBITO PARCELADO | D - DEBITO INSCRITO DIVIDA ATIVA</p>"
            f"<a href='{INICIO}'>Voltar</a></form>"
            f"<form id='formAcoes' method='post' action='{EXTRATO_DEBITO}'>"
            "<button id='formExtratoDebito:j_idt110' type='submit' class='ui-button btn btn-secondary' onclick='return emitirGuia()'>"
            "<span class='ui-button-icon-left ui-icon'></span><span class='ui-button-text ui-c'>Emitir Guia</span></button>"
            "<button id='formExtratoDebito:j_idt111' type='submit' class='ui-button btn btn-secondary'>"
            "<span class='ui-button-icon-left ui-icon'></span><span class='ui-button-text ui-c'>Extrato Débito</span></button>"
            f"<div style='display: none;'><button id='btnDownloadArquivo' type='submit' formaction='{DOWNLOAD}'><span class='ui-button-text ui-c'>ui-button</span></button></div>"
            "</form>"
        )

    def guide_pdf(self, cad: Cadastro) -> bytes:
        codes = self.emissions[-1] if self.emissions else []
        chosen = [r for r in self.rows if f"{r.cod}/{r.parcela}" in codes]
        total = sum(float(r.total.replace(".", "").replace(",", ".")) for r in chosen) + float(self.emolument.replace(",", "."))
        text = self.pdf_text
        if text is None:
            text = "\n".join(
                [
                    "PREFEITURA MUNICIPAL (DOCUMENTO FICTICIO DE TESTE)",
                    "DOCUMENTO DE ARRECADACAO MUNICIPAL",
                    f"CNPJ: {fmt_cnpj(cad.doc)}",
                    f"Inscricao municipal: {cad.inscricao}",
                    "Lancamentos: " + ", ".join(f"{r.cod} parc {r.parcela}" for r in chosen),
                    "Total a pagar: R$ " + f"{total:,.2f}".replace(",", "X").replace(".", ",").replace("X", "."),
                ]
            )
        return make_pdf(text.split("\n"))

    def statement_pdf(self, cad: Cadastro) -> bytes:
        text = self.statement_text
        if text is None:
            text = "\n".join(
                [
                    "PREFEITURA MUNICIPAL (DOCUMENTO FICTICIO DE TESTE)",
                    "EXTRATO DE DEBITOS",
                    f"CNPJ: {fmt_cnpj(cad.doc)}",
                    f"Inscricao municipal: {cad.inscricao}",
                ]
                + [f"{r.tributo} {r.exercicio} parc {r.parcela} total {r.total}" for r in self.rows]
            )
        return make_pdf(text.split("\n"))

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
            try:
                codes = json.loads(request.post_data or "{}").get("codes") or []
            except ValueError:
                codes = []
            self.emissions.append(codes)
            mode = self.emit_mode
            res: dict = {}
            if mode in ("download", "html", "download_tarde", "info_e_download"):
                res["download"] = True
                if mode == "download_tarde":
                    res["atraso"] = 1500
                if mode == "info_e_download":
                    res["info"] = "Guia gerada. O download vai começar."
                    res["atraso"] = 1200
            elif mode == "popup":
                res["popup"] = GUIA_PDF
            elif mode == "dia_util":
                res["toast"] = "Data do cálculo deve ser um dia útil."
            return route.fulfill(status=200, content_type="application/json", body=json.dumps(res))
        if path == DOWNLOAD and session["selected"]:
            if self.emit_mode == "html":
                return route.fulfill(status=200, content_type="text/html", headers={"Content-Disposition": 'attachment; filename="erro.html"'},
                                     body="<html><body>Erro ao gerar a guia</body></html>")
            return route.fulfill(status=200, content_type="application/pdf",
                                 headers={"Content-Disposition": 'attachment; filename="guia_6546021.pdf"'}, body=self.guide_pdf(session["selected"]))
        if path == GUIA_PDF and session["selected"]:
            return route.fulfill(status=200, content_type="application/pdf", body=self.guide_pdf(session["selected"]))
        if path == EXTRATO_DEBITO:
            self.actions += 1
            self.extrato_debito += 1
            self.statement_posts.append(request.post_data or "")
            mode = self.statement_mode
            cad = session["selected"]
            if mode == "download" and cad:
                return route.fulfill(status=200, content_type="application/pdf",
                                     headers={"Content-Disposition": 'attachment; filename="extratoDebito.pdf"'}, body=self.statement_pdf(cad))
            if mode == "inline" and cad:
                return route.fulfill(status=200, content_type="application/pdf", body=self.statement_pdf(cad))
            if mode == "html":
                return route.fulfill(status=200, content_type="text/html", headers={"Content-Disposition": 'attachment; filename="erro.html"'},
                                     body="<html><body>Erro ao gerar o extrato</body></html>")
            if mode == "toast" and cad:
                toast = ("<div id='toast-container' class='toast-top-full-width'><div class='toast toast-error'>"
                         "<div class='toast-message'>Não foi possível gerar o extrato.</div></div></div>")
                return send(self.extrato_page(cad, "", 1).replace("</body>", toast + "</body>"))
            if mode == "nada" and cad:
                return send(self.extrato_page(cad, "", 1))
            return send(self.page("<p>Extrato de débito (não deveria ter sido pedido).</p>"))
        if path == EXTRATO and session["selected"]:
            year = form.get(YEAR_FIELD, query.get("exercicio", "")).strip()
            return send(self.extrato_page(session["selected"], year, int(query.get("pagina", "1"))))
        return send(self.page("<h1>Não encontrado</h1>"), 404)
