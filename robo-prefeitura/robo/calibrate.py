"""Calibragem: abre o portal numa janela, VOCÊ faz o login, e o robô guarda só o "esqueleto" de cada tela.

Nada é preenchido pelo robô. Antes de gravar, os campos digitados, o estado da sessão (ViewState), scripts e
imagens são removidos e todos os números são trocados por 9. Os arquivos ficam em robo-prefeitura/calibragem
e servem para ajustar os rótulos em selectors.py ou config/seletores.json.
"""

from __future__ import annotations

import re
from datetime import datetime

from playwright.sync_api import sync_playwright

from .config import ROOT, Settings

_SANITIZE_JS = r"""
() => {
  const doc = document.documentElement.cloneNode(true);
  doc.querySelectorAll('script, style, noscript, svg, img, iframe, canvas, video, audio, link, meta').forEach((e) => e.remove());
  doc.querySelectorAll('input, textarea, select').forEach((e) => {
    e.removeAttribute('value');
    if (e.tagName === 'TEXTAREA') e.textContent = '';
    if (e.type === 'hidden') e.remove();
  });
  const mask = (s) => s.replace(/[0-9]/g, '9').replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, 'email@mascarado');
  const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) n.nodeValue = mask(n.nodeValue);
  doc.querySelectorAll('*').forEach((e) => {
    for (const a of [...e.attributes]) {
      if (['href', 'action', 'title', 'alt', 'placeholder', 'aria-label', 'data-label', 'onclick'].includes(a.name)) e.setAttribute(a.name, mask(a.value));
      if (a.name.startsWith('on') && a.name !== 'onclick') e.removeAttribute(a.name);
    }
  });
  return '<!-- tela guardada pela calibragem: valores mascarados -->\n' + doc.outerHTML;
}
"""


def run(settings: Settings) -> int:
    out = ROOT / "calibragem"
    out.mkdir(exist_ok=True)
    print("\nCALIBRAGEM DO ROBÔ DA PREFEITURA")
    print("1) Na janela que vai abrir, faça o login VOCÊ MESMO com o CNPJ e a senha da empresa de teste.")
    print("2) Em cada tela importante, volte aqui e aperte Enter para guardar a tela:")
    print("   a) a tela de acesso (antes de entrar)   b) SELECIONAR CADASTRO (se aparecer)")
    print("   c) a tela com os Dados Empresa           d) Extrato/Guia com a lista de débitos (e a 2ª página, se houver)")
    print("3) Para terminar, digite F e aperte Enter.\n")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=False)
        context = browser.new_context(locale="pt-BR", timezone_id="America/Fortaleza", accept_downloads=False)
        page = context.new_page()
        page.goto(settings.portal_login_url)
        n = 0
        try:
            while True:
                answer = input("Enter = guardar esta tela · F = terminar: ").strip().lower()
                if answer == "f":
                    break
                pages = [p for p in context.pages if not p.is_closed()]
                if not pages:
                    print("A janela foi fechada.")
                    break
                current = pages[-1]
                n += 1
                html = current.evaluate(_SANITIZE_JS)
                path = re.sub(r"[?#].*$", "", current.url)
                stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
                file = out / f"{stamp}-tela{n}.html"
                file.write_text(f"<!-- endereço: {path} -->\n" + html, encoding="utf-8")
                print(f"  guardada: {file.name}  ({path})")
        finally:
            context.close()
            browser.close()
    print(f"\nPronto: {n} tela(s) em {out}")
    return 0
