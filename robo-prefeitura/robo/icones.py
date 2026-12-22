"""Desenho do ícone do robô: um documento branco num círculo colorido.

A cor mostra o estado (ao lado do relógio): verde = esperando pedidos; azul = trabalhando;
laranja = sem conexão ou atualizando; vermelho = precisa de você (ativar) ou erro; cinza = ligando ou desligado.
O ícone do programa (instalador e atalhos) usa o azul do sistema.
"""

from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

BRAND = (31, 95, 209)  # --color-primary do sistema (#1f5fd1)
GREEN = (22, 163, 74)
ORANGE = (217, 119, 6)
RED = (220, 38, 38)
GRAY = (107, 114, 128)

STATUS_COLORS: dict[str, tuple[int, int, int]] = {
    "iniciando": GRAY,
    "esperando": GREEN,
    "trabalhando": BRAND,
    "aguardando_chave": ORANGE,
    "sem_conexao": ORANGE,
    "atualizando": ORANGE,
    "desligando": ORANGE,
    "ativar": RED,
    "desativado": RED,
    "erro": RED,
    "parado": GRAY,
}


def draw(color: tuple[int, int, int] = BRAND, size: int = 64) -> Image.Image:
    """Desenha em 256 px e reduz (bordas suaves também em 16 px)."""
    s = 256
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse((4, 4, s - 4, s - 4), fill=(*color, 255))
    # documento
    d.rounded_rectangle((76, 52, 180, 204), radius=16, fill=(255, 255, 255, 255))
    # linhas do documento (na cor do fundo)
    for y in (92, 122, 152):
        d.rounded_rectangle((98, y, 158, y + 12), radius=6, fill=(*color, 255))
    d.rounded_rectangle((98, 176, 136, 186), radius=5, fill=(*color, 255))
    return img.resize((size, size), Image.LANCZOS)


def for_status(status: str, size: int = 64) -> Image.Image:
    return draw(STATUS_COLORS.get(status, GRAY), size)


def save_ico(path: Path) -> Path:
    """Ícone do programa (.ico com vários tamanhos), para o instalador e os atalhos."""
    path.parent.mkdir(parents=True, exist_ok=True)
    base = draw(BRAND, 256)
    base.save(path, format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    return path
