"""Textos e rótulos do Portal THE 4 num lugar só (conferidos na calibragem de 19/12/2026).

Títulos de tela ("SELECIONAR CADASTRO", "Dados Empresa", "VISUALIZAR DÉBITOS") valem com maiúsculas e minúsculas
exatas, porque o menu lateral repete as mesmas palavras ("Selecionar cadastro").

Se o portal mudar um rótulo, dá para ajustar sem mexer no código: crie config/seletores.json só com o que
mudou (mesma estrutura). Ex.: {"login": {"acessar": ["Entrar"]}}
"""

from __future__ import annotations

import copy
import json
from pathlib import Path

from .config import ROOT

DEFAULTS: dict = {
    "processando": ["Processando"],
    "login": {
        "documento": ["CPF/CNPJ", "CPF / CNPJ", "CNPJ"],
        "senha": ["Senha"],
        "acessar": ["Acessar"],
        "erro_senha": ["senha inválida", "senha incorreta", "usuário ou senha", "usuário e/ou senha", "login inválido", "não confere", "dados inválidos"],
        "verificacao": ["não sou um robô", "captcha", "código de verificação", "verifique que você é humano"],
    },
    "cadastro": {
        "titulo": ["SELECIONAR CADASTRO"],
        "coluna_tipo": ["Cadastro", "Tipo"],
        "coluna_documento": ["CPF/CNPJ", "CNPJ", "Documento"],
        "coluna_inscricao": ["Insc. municipal", "Inscrição municipal", "Inscrição", "Insc"],
        "tipo_empresa": "Empresa",
        "botao": ["Selecionar"],
    },
    "dados_empresa": {"titulo": ["Dados Empresa", "Dados da Empresa"], "inscricao": ["Inscrição municipal", "Inscrição"]},
    "extrato": {
        "menu": ["Extrato/Guia", "Extrato / Guia"],
        "titulo": ["VISUALIZAR DÉBITOS", "Visualizar Débitos"],
        "colunas_obrigatorias": ["TRIBUTO", "TOTAL"],
        "vazio": ["nenhum registro", "não há débitos", "nenhum débito", "sem débitos", "não existem débitos", "nenhum resultado", "no records found"],
        "proxima": ["Próxima", "Próximo", "Próxima página"],
        # Guia (Etapa 3): o resumo "Selecionado" só aparece depois de marcar alguma linha. O botão de emitir tem
        # que ter exatamente este nome (a guia nunca clica em "Extrato Débito").
        "selecionado": ["Selecionado"],
        "emitir": ["Emitir Guia"],
        # Extrato oficial: botão ao lado de "Emitir Guia"; a tarefa de extrato clica só nele, sem marcar nada.
        "extrato_debito": ["Extrato Débito", "Extrato Debito"],
    },
    "portal_fora": ["temporariamente indisponível", "serviço indisponível", "erro interno", "tente novamente mais tarde", "service unavailable"],
}


def _merge(base: dict, extra: dict) -> dict:
    out = copy.deepcopy(base)
    for k, v in extra.items():
        out[k] = _merge(out[k], v) if isinstance(v, dict) and isinstance(out.get(k), dict) else v
    return out


def load(path: Path | None = None) -> dict:
    path = path or ROOT / "config" / "seletores.json"
    if path.exists():
        return _merge(DEFAULTS, json.loads(path.read_text(encoding="utf-8")))
    return copy.deepcopy(DEFAULTS)
