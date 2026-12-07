#!/usr/bin/env python3
"""从 resources/icon.png 生成 Android 启动图标。

产出：
  res/mipmap-xxxhdpi/ic_launcher.png             432x432 完整图标（API 24/25 用）
  res/mipmap-xxxhdpi/ic_launcher_foreground.png  432x432 透明前景（白色 π）
  res/mipmap-xxxhdpi/ic_launcher_monochrome.png  432x432 纯白剪影（主题图标）

只依赖标准库：手写 PNG 解码/编码，避免引入 Pillow。
"""

import os
import struct
import sys
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SOURCE = os.path.join(os.path.dirname(ROOT), 'resources', 'icon.png')
OUT_DIR = os.path.join(ROOT, 'res', 'mipmap-xxxhdpi')
SIZE = 432
GLYPH_BOX = 0.44  # 前景里字形占画布的比例，落在自适应图标安全区内


def read_png(path):
    data = open(path, 'rb').read()
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise SystemExit('not a png: ' + path)
    pos = 8
    width = height = None
    idat = b''
    while pos < len(data):
        (length,) = struct.unpack('>I', data[pos:pos + 4])
        kind = data[pos + 4:pos + 8]
        chunk = data[pos + 8:pos + 8 + length]
        if kind == b'IHDR':
            width, height, depth, color, comp, filt, interlace = struct.unpack('>IIBBBBB', chunk)
            if depth != 8 or color != 6 or interlace != 0:
                raise SystemExit('unsupported png: depth=%d color=%d interlace=%d' % (depth, color, interlace))
        elif kind == b'IDAT':
            idat += chunk
        elif kind == b'IEND':
            break
        pos += 12 + length

    raw = zlib.decompress(idat)
    stride = width * 4
    out = bytearray(width * height * 4)
    prev = bytearray(stride)
    offset = 0
    for y in range(height):
        mode = raw[offset]
        offset += 1
        line = bytearray(raw[offset:offset + stride])
        offset += stride
        if mode == 1:
            for i in range(4, stride):
                line[i] = (line[i] + line[i - 4]) & 0xFF
        elif mode == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 0xFF
        elif mode == 3:
            for i in range(stride):
                left = line[i - 4] if i >= 4 else 0
                line[i] = (line[i] + ((left + prev[i]) >> 1)) & 0xFF
        elif mode == 4:
            for i in range(stride):
                a = line[i - 4] if i >= 4 else 0
                b = prev[i]
                c = prev[i - 4] if i >= 4 else 0
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 0xFF
        elif mode != 0:
            raise SystemExit('bad filter %d at row %d' % (mode, y))
        out[y * stride:(y + 1) * stride] = line
        prev = line
    return width, height, out


def write_png(path, width, height, pixels):
    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw += pixels[y * stride:(y + 1) * stride]

    def chunk(kind, payload):
        return (struct.pack('>I', len(payload)) + kind + payload
                + struct.pack('>I', zlib.crc32(kind + payload) & 0xFFFFFFFF))

    png = b'\x89PNG\r\n\x1a\n'
    png += chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
    png += chunk(b'IDAT', zlib.compress(bytes(raw), 9))
    png += chunk(b'IEND', b'')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'wb').write(png)


def area_resize(width, height, pixels, dst_w, dst_h, src_box=None):
    """面积平均缩放；src_box=(x,y,w,h) 表示只取源图的一部分。"""
    if src_box is None:
        src_box = (0, 0, width, height)
    sx, sy, sw, sh = src_box
    out = bytearray(dst_w * dst_h * 4)
    for dy in range(dst_h):
        y0 = sy + sh * dy / dst_h
        y1 = sy + sh * (dy + 1) / dst_h
        for dx in range(dst_w):
            x0 = sx + sw * dx / dst_w
            x1 = sx + sw * (dx + 1) / dst_w
            acc = [0.0, 0.0, 0.0, 0.0]
            total = 0.0
            iy = int(y0)
            while iy < y1:
                fy = min(y1, iy + 1) - max(y0, iy)
                ix = int(x0)
                while ix < x1:
                    fx = min(x1, ix + 1) - max(x0, ix)
                    weight = fx * fy
                    if weight > 0:
                        idx = (iy * width + ix) * 4
                        # 预乘 alpha，避免透明边缘发黑
                        a = pixels[idx + 3] / 255.0
                        acc[0] += pixels[idx] * a * weight
                        acc[1] += pixels[idx + 1] * a * weight
                        acc[2] += pixels[idx + 2] * a * weight
                        acc[3] += pixels[idx + 3] * weight
                        total += weight
                    ix += 1
                iy += 1
            if total <= 0:
                continue
            alpha = acc[3] / total
            idx = (dy * dst_w + dx) * 4
            if alpha > 0:
                scale = 255.0 / acc[3]
                out[idx] = min(255, int(acc[0] * scale + 0.5))
                out[idx + 1] = min(255, int(acc[1] * scale + 0.5))
                out[idx + 2] = min(255, int(acc[2] * scale + 0.5))
            out[idx + 3] = min(255, int(alpha + 0.5))
    return out


def glyph_layer(width, height, pixels):
    """把白 π 抠出来：用「最暗通道」估计白色覆盖度，其余区域透明。"""
    layer = bytearray(len(pixels))
    left, top, right, bottom = width, height, -1, -1
    for y in range(height):
        for x in range(width):
            idx = (y * width + x) * 4
            r, g, b, a = pixels[idx], pixels[idx + 1], pixels[idx + 2], pixels[idx + 3]
            dark = min(r, g, b)
            cover = (dark - 190) / 45.0
            cover = 0.0 if cover < 0 else (1.0 if cover > 1 else cover)
            alpha = int(cover * a + 0.5)
            if alpha > 8:
                layer[idx] = r
                layer[idx + 1] = g
                layer[idx + 2] = b
                layer[idx + 3] = alpha
                if x < left:
                    left = x
                if x > right:
                    right = x
                if y < top:
                    top = y
                if y > bottom:
                    bottom = y
    if right < 0:
        raise SystemExit('没有从图标里找到白色字形')
    return layer, (left, top, right - left + 1, bottom - top + 1)


def compose_glyph(width, height, layer, box):
    """把字形等比缩放到 box*SIZE，居中放到透明画布上。"""
    gx, gy, gw, gh = box
    scale = (SIZE * GLYPH_BOX) / max(gw, gh)
    dst_w = max(1, int(round(gw * scale)))
    dst_h = max(1, int(round(gh * scale)))
    scaled = area_resize(width, height, layer, dst_w, dst_h, (gx, gy, gw, gh))
    canvas = bytearray(SIZE * SIZE * 4)
    ox = (SIZE - dst_w) // 2
    oy = (SIZE - dst_h) // 2
    for y in range(dst_h):
        row = (y * dst_w) * 4
        target = ((oy + y) * SIZE + ox) * 4
        canvas[target:target + dst_w * 4] = scaled[row:row + dst_w * 4]
    return canvas


def monochrome(layer):
    out = bytearray(len(layer))
    for i in range(0, len(layer), 4):
        a = layer[i + 3]
        out[i] = out[i + 1] = out[i + 2] = 255
        out[i + 3] = a
    return out


def main():
    width, height, pixels = read_png(SOURCE)
    os.makedirs(OUT_DIR, exist_ok=True)

    write_png(os.path.join(OUT_DIR, 'ic_launcher.png'), SIZE, SIZE,
              area_resize(width, height, pixels, SIZE, SIZE))

    layer, box = glyph_layer(width, height, pixels)
    foreground = compose_glyph(width, height, layer, box)
    write_png(os.path.join(OUT_DIR, 'ic_launcher_foreground.png'), SIZE, SIZE, foreground)
    write_png(os.path.join(OUT_DIR, 'ic_launcher_monochrome.png'), SIZE, SIZE, monochrome(foreground))

    # 取对角两端的颜色给自适应图标做渐变背景
    top_left = pixels[(int(height * 0.18) * width + int(width * 0.18)) * 4:][:3]
    bottom_right = pixels[(int(height * 0.82) * width + int(width * 0.82)) * 4:][:3]
    print('glyph box %s -> scale %.3f' % (box, (SIZE * GLYPH_BOX) / max(box[2], box[3])))
    print('bg #%02X%02X%02X -> #%02X%02X%02X' % (tuple(top_left) + tuple(bottom_right)))


if __name__ == '__main__':
    sys.exit(main())
