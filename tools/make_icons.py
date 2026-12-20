#!/usr/bin/env python3
"""生成 PWA 图标（web/icons/*.png）。需要 Pillow；仅在修改图标设计时重新运行。"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web" / "icons"
CORAL = (204, 120, 92, 255)
CORAL_DEEP = (169, 88, 62, 255)
CREAM = (250, 249, 245, 255)
INK = (20, 20, 19, 255)
CORAL_SOFT = (185, 107, 80, 255)
WHITE = (255, 255, 255, 255)


def draw_icon(rounded: bool, content_scale: float = 1.0) -> Image.Image:
    """在 1024 画布上绘制图标（2 倍超采样后缩小到 512 输出）。"""
    S = 1024  # 2x of 512
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if rounded:
        d.rounded_rectangle((0, 0, S - 1, S - 1), radius=224, fill=CORAL)
        d.rounded_rectangle((0, S * 0.62, S - 1, S - 1), radius=224, fill=CORAL)
        d.rectangle((0, S * 0.62, S - 1, S * 0.90), fill=CORAL)
        d.ellipse((S * 0.08, S * 0.08, S * 0.55, S * 0.55), fill=CORAL_SOFT)
    else:
        d.rectangle((0, 0, S, S), fill=CORAL)
        d.ellipse((S * 0.02, S * 0.0, S * 0.62, S * 0.58), fill=CORAL_SOFT)

    def sc(v: float) -> float:
        """把 0—1 的设计坐标映射到画布，并按 content_scale 围绕中心缩放。"""
        return S * (0.5 + (v - 0.5) * content_scale)

    # 放大镜镜片（奶油色底）
    lens_cx, lens_cy, lens_r = 0.47, 0.46, 0.215
    d.ellipse((sc(lens_cx - lens_r), sc(lens_cy - lens_r), sc(lens_cx + lens_r), sc(lens_cy + lens_r)), fill=CREAM)
    # 镜框
    ring_w = S * 0.070 * content_scale
    d.ellipse(
        (sc(lens_cx - lens_r), sc(lens_cy - lens_r), sc(lens_cx + lens_r), sc(lens_cy + lens_r)),
        outline=INK,
        width=int(round(ring_w)),
    )
    # 手柄
    import math

    hx1, hy1 = sc(lens_cx + lens_r * 0.76), sc(lens_cy + lens_r * 0.76)
    hx2, hy2 = sc(0.80), sc(0.80)
    hw = int(round(S * 0.082 * content_scale))
    d.line((hx1, hy1, hx2, hy2), fill=INK, width=hw)
    for (x, y) in ((hx1, hy1), (hx2, hy2)):
        d.ellipse((x - hw / 2, y - hw / 2, x + hw / 2, y + hw / 2), fill=INK)
    # 镜片里的“发现”：橙色圆点 + 高光
    dot_r = 0.085
    d.ellipse((sc(lens_cx - dot_r), sc(lens_cy - dot_r), sc(lens_cx + dot_r), sc(lens_cy + dot_r)), fill=CORAL)
    hl_r = 0.028
    d.ellipse((sc(lens_cx - dot_r * 0.45 - hl_r), sc(lens_cy - dot_r * 0.45 - hl_r), sc(lens_cx - dot_r * 0.45 + hl_r), sc(lens_cy - dot_r * 0.45 + hl_r)), fill=CREAM)
    return img


def resize(img: Image.Image, size: int) -> Image.Image:
    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    base = draw_icon(rounded=True, content_scale=1.0)
    resize(base, 512).save(OUT / "icon-512.png")
    resize(base, 192).save(OUT / "icon-192.png")
    resize(base, 180).save(OUT / "apple-touch-icon.png")
    maskable = draw_icon(rounded=False, content_scale=0.72)
    resize(maskable, 512).save(OUT / "icon-maskable-512.png")
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
