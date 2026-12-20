"""Calibragem: abre o portal numa janela, VOCÊ faz o login, e o robô guarda só o "esqueleto" de cada tela.

Nada é preenchido pelo robô. Antes de gravar, os campos digitados, o estado da sessão (ViewState), scripts e
imagens são removidos e todos os números são trocados por 9. Os arquivos ficam em robo-prefeitura/calibragem
e servem para ajustar os rótulos em selectors.py ou config/seletores.json.

Guia e extrato: se você clicar em "Emitir Guia" ou em "Extrato Débito" durante a calibragem, o robô anota como o
arquivo chegou (download, aba nova ou resposta em PDF), o nome e o tamanho, e guarda só o esqueleto do texto do
PDF, com os números trocados por 9. O PDF em si não é guardado.
"""

from __future__ import annotations

import io
import re
from datetime import datetime
from pathlib import Path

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


def _mask(text: str) -> str:
    return re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "email@mascarado", re.sub(r"[0-9]", "9", text or ""))


def _describe_file(data: bytes) -> list[str]:
    """Esqueleto do arquivo recebido: tipo, páginas e texto com os números trocados por 9."""
    lines = [f"tamanho: {len(data)} bytes", f"começa com %PDF-: {'sim' if data.startswith(b'%PDF-') else 'não'}"]
    if not data.startswith(b"%PDF-"):
        lines.append("início (mascarado): " + _mask(data[:200].decode("latin-1", "replace")))
        return lines
    try:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(data))
        text = "\n".join((pg.extract_text() or "") for pg in list(reader.pages)[:5])
        lines += [f"páginas: {len(reader.pages)}", f"caracteres de texto: {len(text)}", "", "texto (números trocados por 9):", _mask(text)]
    except Exception as exc:  # noqa: BLE001
        lines.append(f"não deu para ler o texto: {exc.__class__.__name__}")
    return lines


class _FileWatcher:
    """Anota o que o portal manda depois de "Emitir Guia" ou "Extrato Débito", sem guardar o documento."""

    def __init__(self, context, out: Path) -> None:
        self.out = out
        self.events: list[str] = []
        self.downloads: list = []
        self.n = 0
        context.on("page", self._watch)
        context.on("response", self._on_response)
        for page in context.pages:
            self._watch(page)

    def _watch(self, page) -> None:
        page.on("download", self._on_download)
        if len(page.context.pages) > 1:
            self.events.append(f"{datetime.now():%H:%M:%S} aba nova aberta")

    def _on_download(self, download) -> None:
        self.downloads.append(download)
        self.events.append(f"{datetime.now():%H:%M:%S} download: {_mask(download.suggested_filename or '')}")

    def _on_response(self, response) -> None:
        try:
            h = response.headers
        except Exception:  # noqa: BLE001
            return
        kind, disp = h.get("content-type") or "", h.get("content-disposition") or ""
        if "pdf" in kind.lower() or "attachment" in disp.lower():
            path = re.sub(r"[?#].*$", "", response.url)
            self.events.append(f"{datetime.now():%H:%M:%S} resposta {response.status} {kind} | {_mask(disp)} | {_mask(path)}")

    def flush(self, stamp: str) -> None:
        for d in self.downloads:
            self.n += 1
            try:
                path = d.path()
                data = Path(path).read_bytes() if path else b""
            except Exception as exc:  # noqa: BLE001
                data = b""
                self.events.append(f"download não terminou: {exc.__class__.__name__}")
            file = self.out / f"{stamp}-arquivo{self.n}.txt"
            file.write_text("\n".join([f"nome sugerido: {_mask(d.suggested_filename or '')}"] + _describe_file(data)), encoding="utf-8")
            print(f"  arquivo recebido do portal anotado em {file.name} (o PDF não foi guardado)")
        self.downloads.clear()
        if self.events:
            file = self.out / f"{stamp}-eventos.txt"
            file.write_text("\n".join(self.events), encoding="utf-8")
            print(f"  o que o portal mandou: {file.name}")


def run(settings: Settings) -> int:
    out = ROOT / "calibragem"
    out.mkdir(exist_ok=True)
    print("\nCALIBRAGEM DO ROBÔ DA PREFEITURA")
    print("1) Na janela que vai abrir, faça o login VOCÊ MESMO com o CNPJ e a senha da empresa de teste.")
    print("2) Em cada tela importante, volte aqui e aperte Enter para guardar a tela:")
    print("   a) a tela de acesso (antes de entrar)   b) SELECIONAR CADASTRO (se aparecer)")
    print("   c) a tela com os Dados Empresa           d) Extrato/Guia com a lista de débitos (e a 2ª página, se houver)")
    print("   e) para o extrato: SEM marcar nenhuma taxa, clique em Extrato Débito e aperte Enter quando o PDF chegar")
    print("   f) para a guia (só em dia útil): marque UMA taxa, guarde a tela, clique em Emitir Guia e guarde o que aparecer")
    print("3) Para terminar, digite F e aperte Enter.\n")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=False)
        # Downloads aceitos só numa pasta temporária do navegador (apagada no fim), para anotar o esqueleto.
        context = browser.new_context(locale="pt-BR", timezone_id="America/Fortaleza", accept_downloads=True)
        watcher = _FileWatcher(context, out)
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
                watcher.flush(stamp)
        finally:
            try:
                watcher.flush(datetime.now().strftime("%Y%m%d-%H%M%S"))
            except Exception:  # noqa: BLE001
                pass
            context.close()
            browser.close()
    print(f"\nPronto: {n} tela(s) em {out}")
    return 0
