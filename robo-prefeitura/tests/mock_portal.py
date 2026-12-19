"""Portal THE 4 simulado (dados fictícios), servido pelo próprio Playwright num endereço que não existe (.invalid).

Cada contexto do navegador ganha uma sessão nova: assim os testes provam que uma empresa não reaproveita o
login da outra.
"""

from __future__ import annotations

import html
from dataclasses import dataclass, field
from urllib.parse import parse_qs, urlparse

BASE = "https://portal-teste.invalid"
LOGIN = f"{BASE}/portal-web/paginas/login/"
EXTRATO = "/portal-web/paginas/extratodebito/extratodebito.jsf"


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
    situacao: str = "ABERTO"


@dataclass
class Cadastro:
    tipo: str
    doc: str
    inscricao: str
    nome: str = "EMPRESA FICTICIA LTDA"


@dataclass
class MockPortal:
    cnpj: str = "11222333000181"
    password: str = "senha-ficticia"
    cadastros: list[Cadastro] = field(default_factory=list)
    rows: list[Row] = field(default_factory=list)
    page_size: int = 2
    down: bool = False
    captcha: bool = False
    fake_login_url: str | None = None  # página falsa com os mesmos campos, noutro endereço
    dados_cnpj: str | None = None  # CNPJ mostrado em "Dados Empresa" (para testar divergência)
    logins: int = 0
    password_posts: int = 0

    def install(self, context) -> None:
        session: dict = {"logged": False, "selected": None}
        context.route(f"{BASE}/**", lambda route, request: self.handle(route, request, session))
        if self.fake_login_url:
            # Página falsa com os mesmos campos: o robô não pode entregar a senha para ela.
            other = urlparse(self.fake_login_url)
            context.route(f"{other.scheme}://{other.hostname}/**", self.handle_fake)

    def handle_fake(self, route, request) -> None:
        if request.method == "POST" and "senha=" in (request.post_data or ""):
            self.password_posts += 1
        route.fulfill(status=200, content_type="text/html; charset=utf-8", body=self.login_page())

    # ---------- páginas ----------
    @staticmethod
    def page(body: str, title: str = "Portal do Contribuinte") -> str:
        return (
            "<!doctype html><html lang='pt-BR'><head><meta charset='utf-8'><title>" + title + "</title></head><body>"
            "<div id='bloqueio' style='display:none'>Processando...</div>" + body + "</body></html>"
        )

    def login_page(self, error: str = "") -> str:
        msg = f"<div class='ui-messages-error'>{error}</div>" if error else ""
        return self.page(
            "<h1>Acesso</h1>" + msg + "<form method='post' action='/portal-web/paginas/login/'>"
            "<label for='doc'>CPF/CNPJ</label><input id='doc' name='doc' type='text'>"
            "<label for='senha'>Senha</label><input id='senha' name='senha' type='password'>"
            "<button type='submit'>Acessar</button><a href='#'>Esqueci minha senha</a></form>"
        )

    def select_page(self) -> str:
        rows = "".join(
            f"<tr><td><input type='radio' name='cad' value='{i}' aria-label='Escolher'></td><td>{c.tipo}</td>"
            f"<td>{fmt_cnpj(c.doc)}</td><td>{c.inscricao}</td><td>{html.escape(c.nome)}</td></tr>"
            for i, c in enumerate(self.cadastros)
        )
        return self.page(
            "<h2>SELECIONAR CADASTRO</h2><form method='post' action='/portal-web/paginas/selecionar.jsf'>"
            "<table><thead><tr><th></th><th>Cadastro</th><th>CPF/CNPJ</th><th>Inscrição</th><th>Nome</th></tr></thead>"
            f"<tbody>{rows}</tbody></table><button type='submit'>Selecionar</button></form>"
        )

    def home_page(self, cad: Cadastro) -> str:
        shown = self.dados_cnpj or cad.doc
        return self.page(
            f"<nav><a href='{EXTRATO}'>Extrato/Guia</a><a href='#'>Certidões</a></nav>"
            "<section><h3>Dados Empresa</h3>"
            f"<p>Razão Social: {html.escape(cad.nome)}</p><p>CNPJ: {fmt_cnpj(shown)}</p><p>Inscrição Municipal: {cad.inscricao}</p>"
            "</section><p>Saldo devedor: R$ 9.999,99</p>"
        )

    def extrato_page(self, cad: Cadastro, year: str, page_no: int) -> str:
        rows = [r for r in self.rows if not year or str(r.exercicio) == year]
        start = (page_no - 1) * self.page_size
        shown = rows[start : start + self.page_size]
        years = sorted({r.exercicio for r in self.rows})
        options = "<option value=''>Todos</option>" + "".join(
            f"<option value='{y}'{' selected' if str(y) == year else ''}>{y}</option>" for y in years
        )
        head = "".join(
            f"<th>{h}</th>"
            for h in ["", "Tributo", "Exercício", "Parcela", "Cód. Lacto", "Vencimento", "Vlr Lançado", "Vlr Atualizado", "Jur/Mul/Desc", "Total", "Atraso", "Situação"]
        )
        body = "".join(
            f"<tr><td><input type='checkbox' aria-label='Marcar'></td><td>{r.tributo}</td><td>{r.exercicio}</td><td>{r.parcela}</td><td>{r.cod}</td>"
            f"<td>{r.venc}</td><td>{r.lancado}</td><td>{r.atualizado}</td><td>{r.jur}</td><td>{r.total}</td><td>{r.atraso}</td><td>{r.situacao}</td></tr>"
            for r in shown
        )
        if not rows:
            table = "<p>Nenhum registro encontrado.</p>"
        else:
            table = f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"
        more = start + self.page_size < len(rows)
        nav = (
            f"<a href='{EXTRATO}?exercicio={year}&pagina={page_no + 1}'>Próxima</a>"
            if more
            else "<span class='disabled'>Próxima</span>"
        )
        return self.page(
            f"<h2>VISUALIZAR DÉBITOS</h2><p>Contribuinte: {html.escape(cad.nome)} - CNPJ: {fmt_cnpj(cad.doc)}</p>"
            f"<form method='get' action='{EXTRATO}'><label for='ex'>Exercício</label><select id='ex' name='exercicio'>{options}</select>"
            f"<button type='submit'>Pesquisar</button></form>{table}<div class='paginador'>{nav}</div>"
            "<div>Selecionado: 0 débito(s) - R$ 0,00 · Emolumentos: R$ 3,88</div><button type='button'>Emitir Guia</button>"
        )

    # ---------- roteamento ----------
    def handle(self, route, request, session: dict) -> None:
        url = urlparse(request.url)
        path = url.path
        query = {k: v[0] for k, v in parse_qs(url.query).items()}
        form = {k: v[0] for k, v in parse_qs(request.post_data or "").items()} if request.method == "POST" else {}

        def send(body: str, status: int = 200) -> None:
            route.fulfill(status=status, content_type="text/html; charset=utf-8", body=body)

        if self.down:
            return send(self.page("<h1>Serviço temporariamente indisponível</h1>"), 503)
        if path.startswith("/portal-web/paginas/login"):
            if request.method == "GET":
                return send(self.login_page())
            self.logins += 1
            if form.get("senha"):
                self.password_posts += 1
            if self.captcha:
                return send(self.page("<p>Confirme que você não é um robô:</p><div class='captcha'>Não sou um robô</div>"))
            doc = "".join(ch for ch in form.get("doc", "") if ch.isalnum()).upper()
            if doc != self.cnpj or form.get("senha") != self.password:
                return send(self.login_page("Usuário ou senha inválidos."))
            session["logged"] = True
            mine = [c for c in self.cadastros if c.doc == self.cnpj]
            if len(mine) == 1:
                session["selected"] = mine[0]
                return send(self.home_page(mine[0]))
            return send(self.select_page())
        if not session["logged"]:
            return send(self.login_page("Sessão expirada. Entre de novo."))
        if path.endswith("selecionar.jsf"):
            session["selected"] = self.cadastros[int(form["cad"])]
            return send(self.home_page(session["selected"]))
        if path == EXTRATO:
            return send(self.extrato_page(session["selected"], query.get("exercicio", ""), int(query.get("pagina", "1"))))
        return send(self.page("<h1>Não encontrado</h1>"), 404)
