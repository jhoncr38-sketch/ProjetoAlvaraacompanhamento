"""Leitura dos textos do portal: valores em reais, datas, identificadores e cabeçalhos da tabela do extrato."""

from __future__ import annotations

import re
import unicodedata
from datetime import date
from decimal import Decimal, InvalidOperation


def strip_accents(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn")


def norm_text(text: str | None) -> str:
    """Maiúsculas, sem acentos, pontuação vira espaço, espaços simples."""
    t = strip_accents(text or "").upper()
    t = re.sub(r"[^0-9A-Z]+", " ", t)
    return t.strip()


def only_alnum(text: str | None) -> str:
    """CNPJ (numérico ou alfanumérico) e inscrição municipal: sem pontuação, sem perder zeros."""
    return re.sub(r"[^0-9A-Z]", "", strip_accents(text or "").upper())


def parse_money(text: str | None) -> str | None:
    """'R$ 1.234,56' → '1234.56'; '(3,88)' ou '-3,88' → '-3.88'; vazio ou '-' → None (ausente não é zero)."""
    t = (text or "").strip()
    if not t or t in {"-", "—", "–"}:
        return None
    negative = t.startswith("-") or (t.startswith("(") and t.endswith(")"))
    t = re.sub(r"[^0-9,.]", "", t)
    if not t or not re.search(r"\d", t):
        return None
    if "," in t:
        t = t.replace(".", "").replace(",", ".")
    elif re.fullmatch(r"\d{1,3}(\.\d{3})+", t):
        t = t.replace(".", "")
    try:
        value = Decimal(t).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None
    return str(-value if negative else value)


def parse_date(text: str | None) -> str | None:
    """'10/09/2026' → '2026-09-10' (data de calendário, sem fuso)."""
    m = re.search(r"(\d{2})/(\d{2})/(\d{4})", text or "")
    if not m:
        return None
    d, mth, y = (int(x) for x in m.groups())
    try:
        return date(y, mth, d).isoformat()
    except ValueError:
        return None


def parse_int(text: str | None) -> int | None:
    m = re.search(r"-?\d+", (text or "").replace(".", ""))
    return int(m.group()) if m else None


def clean(text: str | None) -> str | None:
    t = re.sub(r"\s+", " ", text or "").strip()
    return t or None


# Cabeçalho do extrato (normalizado) → campo da taxa. A ordem importa: o primeiro que casar vence.
HEADER_FIELDS: list[tuple[str, str]] = [
    (r"^TRIBUTO", "tax_name"),
    (r"^EXERC", "fiscal_year"),
    (r"^PARC", "installment"),
    (r"^(COD|CODIGO)( DO)? (LACTO|LANC|LANCAMENTO)", "entry_code"),
    (r"^VENC", "due_date"),
    (r"^(VLR|VALOR) LANC", "launched_amount"),
    (r"^(VLR|VALOR) ATUAL", "updated_amount"),
    (r"^JUR", "charges_amount"),
    (r"^TOTAL", "total"),
    (r"ATRASO|^DIAS", "days_overdue"),
    (r"^SITUA", "municipal_status"),
]

PARSERS = {
    "tax_name": clean,
    "fiscal_year": parse_int,
    "installment": lambda t: (clean(t) or "").lstrip("0") or clean(t),
    "entry_code": clean,
    "due_date": parse_date,
    "launched_amount": parse_money,
    "updated_amount": parse_money,
    "charges_amount": parse_money,
    "total": parse_money,
    "days_overdue": parse_int,
    "municipal_status": clean,
}


def map_headers(headers: list[str]) -> dict[int, str]:
    mapping: dict[int, str] = {}
    used: set[str] = set()
    for i, h in enumerate(headers):
        n = norm_text(h)
        for pattern, field in HEADER_FIELDS:
            if field not in used and re.search(pattern, n):
                mapping[i] = field
                used.add(field)
                break
    return mapping


def row_to_item(mapping: dict[int, str], cells: list[str]) -> dict:
    item: dict = {}
    for i, field in mapping.items():
        if i < len(cells):
            value = PARSERS[field](cells[i])
            if value is not None:
                item[field] = value
    return item


CNPJ_RE = re.compile(r"\b[0-9A-Z]{2}\.?[0-9A-Z]{3}\.?[0-9A-Z]{3}/?[0-9A-Z]{4}-?\d{2}\b")


def cnpjs_in(text: str) -> set[str]:
    return {only_alnum(m) for m in CNPJ_RE.findall((text or "").upper())}
