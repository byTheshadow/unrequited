# -*- coding: utf-8 -*-
"""生成「Unrequited 恋恋不忘」的 PWA 图标（只用 Pillow，无浏览器、无 cairo）。

母图两条路：
  1. 若存在 icons/source/icon-master.png（1024×1024 以上、黑底），直接用它缩放；
  2. 否则按 icons/icon.svg 的几何重绘（同 viewBox 512、同坐标、同透明度）。

产出（全部 RGB / 无 alpha，文件名与 manifest.json、index.html 一一对应）：
  icons/icon-192.png              192  any
  icons/icon-512.png              512  any
  icons/icon-maskable-512.png     512  maskable（内容收进直径 76% 的安全圆）
  icons/apple-touch-icon-180.png  180  iOS 主屏

关于「无 alpha」：iOS 主屏会把带 alpha 的 PNG 填成黑块/白块，安卓也没必要透出底色，
所以四张一律 RGB 满幅不透明。圆角交给系统去裁（iOS 自己圆角、安卓自适应裁切）。

关于 maskable：按「非黑像素到内容中心的最大距离」缩放，让最远的像素落进安全圆内。

运行：python tools/gen-icons.py [--sheet 输出路径.png]
"""

import argparse
import math
import os

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MASTER = os.path.join(ROOT, 'icons', 'source', 'icon-master.png')
OUT = os.path.join(ROOT, 'icons')

# 画布边长（= icon.svg 的 viewBox），内部按 SS 倍超采样再降采样
BASE = 512
SS = 4
D = BASE * SS

BG = (10, 10, 10)          # #0a0a0a，与 icon.svg 的底色一致
FG = (245, 245, 245)       # #f5f5f5
CONTENT_THRESHOLD = 18     # 低于它的算背景黑，不参与 maskable 的内容尺寸计算
MASKABLE_SAFE_RADIUS = 0.38
FONT_PATH = r'C:\Windows\Fonts\msyh.ttc'
FONT_INDEX = 0


# --------------------------------------------------------------------------
# icon.svg 的几何重绘
# --------------------------------------------------------------------------
def _vec_angle(ux, uy, vx, vy):
    """SVG 规范 F.6.5.4 的两向量夹角（带符号）。"""
    dot = ux * vx + uy * vy
    nu = math.hypot(ux, uy)
    nv = math.hypot(vx, vy)
    if nu == 0 or nv == 0:
        return 0.0
    c = max(-1.0, min(1.0, dot / (nu * nv)))
    a = math.acos(c)
    if ux * vy - uy * vx < 0:
        a = -a
    return a


def arc_points(x1, y1, x2, y2, r, large_arc, sweep, steps=720):
    """把 SVG 的椭圆弧（这里 rx=ry=r）按端点参数化采样成折线。

    半径不够短（2r < 弦长）时按规范 F.6.5.2 等比放大——icon.svg 的第二段弧
    r=88 而弦长 211.9，浏览器就是这么渲染的，这里必须照做才不失真。
    """
    rx = ry = float(r)
    x1p = (x1 - x2) / 2.0
    y1p = (y1 - y2) / 2.0

    lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
    if lam > 1.0:
        s = math.sqrt(lam)
        rx *= s
        ry *= s

    num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p
    den = rx * rx * y1p * y1p + ry * ry * x1p * x1p
    coef = math.sqrt(max(0.0, num / den)) if den else 0.0
    if bool(large_arc) == bool(sweep):
        coef = -coef

    cxp = coef * (rx * y1p / ry)
    cyp = coef * (-ry * x1p / rx)
    cx = cxp + (x1 + x2) / 2.0
    cy = cyp + (y1 + y2) / 2.0

    th1 = _vec_angle(1.0, 0.0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    dth = _vec_angle(
        (x1p - cxp) / rx, (y1p - cyp) / ry,
        (-x1p - cxp) / rx, (-y1p - cyp) / ry,
    )
    if sweep == 0 and dth > 0:
        dth -= 2 * math.pi
    elif sweep == 1 and dth < 0:
        dth += 2 * math.pi

    pts = []
    for i in range(steps + 1):
        th = th1 + dth * (i / float(steps))
        pts.append((cx + rx * math.cos(th), cy + ry * math.sin(th)))
    return pts


def sd(px, py, ox, oy):
    """viewBox 坐标 -> 超采样画布坐标。"""
    return (ox + px) * SS, (oy + py) * SS


def redraw_from_svg():
    """按 icons/icon.svg 重绘，返回 RGB 母图（D×D）。"""
    art = Image.new('RGBA', (D, D), (0, 0, 0, 0))

    def paint(mask, cx, cy, opacity):
        alpha = mask.point(lambda v: int(v * opacity))
        layer = Image.new('RGBA', (D, D), FG + (255,))
        art.paste(layer, (0, 0), alpha)

    # 弯月：两段弧拼成的闭合多边形（translate(256,240) 已合并进坐标）
    outer = arc_points(-8, -110, 62, 90, 110, 1, 0)
    inner = arc_points(62, 90, -8, -110, 88, 1, 1)
    poly = [sd(x, y, 256, 240) for (x, y) in outer + inner]
    moon_mask = Image.new('L', (D, D), 0)
    ImageDraw.Draw(moon_mask).polygon(poly, fill=255)
    paint(moon_mask, 0, 0, 0.95)

    # 三个小点
    for dx, dy, rad, op in ((70, -60, 4.0, 0.7), (95, 20, 2.5, 0.5), (-100, 60, 3.0, 0.5)):
        dot = Image.new('L', (D, D), 0)
        x, y = sd(dx, dy, 256, 240)
        rr = rad * SS
        ImageDraw.Draw(dot).ellipse([x - rr, y - rr, x + rr, y + rr], fill=255)
        paint(dot, 0, 0, op)

    # 字标「恋恋不忘」：serif 42px、字距 10、基线 y=440、透明度 0.6
    if os.path.exists(FONT_PATH):
        font = ImageFont.truetype(FONT_PATH, int(round(42 * SS)), index=FONT_INDEX)
        text = '恋恋不忘'
        spacing = 10 * SS
        widths = [font.getlength(ch) for ch in text]
        total = sum(widths) + spacing * (len(text) - 1)
        cursor = 256 * SS - total / 2.0
        text_mask = Image.new('L', (D, D), 0)
        pen = ImageDraw.Draw(text_mask)
        for ch, w in zip(text, widths):
            pen.text((cursor, 440 * SS), ch, font=font, fill=255, anchor='ls')
            cursor += w + spacing
        paint(text_mask, 0, 0, 0.6)
    else:
        print('  ! 找不到 %s，跳过字标' % FONT_PATH)

    canvas = Image.new('RGB', (D, D), BG)
    canvas.paste(art, (0, 0), art)
    return canvas


def load_master():
    if not os.path.exists(MASTER):
        return None
    im = Image.open(MASTER).convert('RGB')
    print('母图：%s  %dx%d' % (MASTER, im.size[0], im.size[1]))
    return im


# --------------------------------------------------------------------------
# 尺寸与安全区
# --------------------------------------------------------------------------
def content_geometry(image):
    """返回 (bbox, 内容中心, 最远内容像素到中心的距离)，单位是母图像素。"""
    lum = image.convert('L')
    mask = lum.point(lambda v: 255 if v > CONTENT_THRESHOLD else 0)
    box = mask.getbbox()
    if not box:
        raise SystemExit('母图里找不到任何内容（全黑？）')

    px = mask.load()
    cx = (box[0] + box[2] - 1) / 2.0
    cy = (box[1] + box[3] - 1) / 2.0
    far = 0.0
    for y in range(box[1], box[3]):
        for x in range(box[0], box[2]):
            if px[x, y] > 0:
                d = math.hypot(x - cx, y - cy)
                if d > far:
                    far = d
    return box, (cx, cy), far


def plain(image, size):
    """any / apple-touch：整幅缩放，底色保留，输出 RGB。"""
    return image.resize((size, size), Image.LANCZOS).convert('RGB')


def maskable(image, size, geo):
    """maskable：内容收进安全圆，落在同尺寸纯底色画布中央。"""
    _, (cx, cy), far = geo
    scale = (MASKABLE_SAFE_RADIUS * size) / far
    w, h = image.size
    scaled = image.resize(
        (max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.LANCZOS
    )
    canvas = Image.new('RGB', (size, size), BG)
    canvas.paste(scaled, (int(round(size / 2.0 - cx * scale)), int(round(size / 2.0 - cy * scale))))
    return canvas


# --------------------------------------------------------------------------
# 对照图：各尺寸 × 圆形/圆角裁切，用来看「安卓裁切会不会切到主体」
# --------------------------------------------------------------------------
def make_sheet(image, geo, path):
    sizes = [252, 192, 180, 96, 48, 32]
    styles = ['circle', 'rounded', 'square']
    pad = 18
    cell_w = max(sizes) + pad * 2
    cell_h = cell_w + 22
    sheet = Image.new('RGB', (cell_w * len(styles), cell_h * len(sizes)), (24, 24, 24))
    draw = ImageDraw.Draw(sheet)
    try:
        label_font = ImageFont.truetype(FONT_PATH, 13, index=FONT_INDEX)
    except Exception:
        label_font = ImageFont.load_default()

    for col, style in enumerate(styles):
        for row, size in enumerate(sizes):
            icon = plain(image, size)
            mask = Image.new('L', (size, size), 0)
            md = ImageDraw.Draw(mask)
            if style == 'circle':
                md.ellipse([0, 0, size - 1, size - 1], fill=255)
            elif style == 'rounded':
                md.rounded_rectangle([0, 0, size - 1, size - 1], radius=int(size * 0.1875), fill=255)
            else:
                md.rectangle([0, 0, size - 1, size - 1], fill=255)
            cell = Image.new('RGB', (size, size), (60, 60, 60))
            cell.paste(icon, (0, 0), mask)
            x = col * cell_w + (cell_w - size) // 2
            y = row * cell_h + (cell_w - size) // 2
            sheet.paste(cell, (x, y))
            draw.text((col * cell_w + 8, row * cell_h + cell_w + 4),
                      '%s %dpx' % (style, size), font=label_font, fill=(190, 190, 190))
    sheet.save(path)
    print('对照图：%s' % path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sheet', default=None, help='额外输出一张裁切对照图')
    args = ap.parse_args()

    image = load_master()
    if image is None:
        print('没有 icons/source/icon-master.png，按 icons/icon.svg 几何重绘 %dx%d' % (D, D))
        image = redraw_from_svg()

    geo = content_geometry(image)
    box, center, far = geo
    print('内容 bbox=%s 中心=(%.1f, %.1f) 最远半径=%.1f（%.3f×边长）'
          % (box, center[0], center[1], far, far / image.size[0]))

    targets = [
        ('icon-192.png', 192, 'plain'),
        ('icon-512.png', 512, 'plain'),
        ('icon-maskable-512.png', 512, 'maskable'),
        ('apple-touch-icon-180.png', 180, 'plain'),
    ]
    for name, size, kind in targets:
        im = maskable(image, size, geo) if kind == 'maskable' else plain(image, size)
        path = os.path.join(OUT, name)
        im.save(path, optimize=True)  # RGB 落盘 -> PNG 色型 2，无 alpha
        print('wrote %-26s %3d  %6d bytes' % (name, size, os.path.getsize(path)))

    if args.sheet:
        make_sheet(image, geo, args.sheet)


if __name__ == '__main__':
    main()
