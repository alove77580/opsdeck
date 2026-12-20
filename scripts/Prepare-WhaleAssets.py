# 作者：Lethe；创建日期：2026-11-17。
"""将已下载的鲸鱼娘白底素材处理成透明、脚底对齐的轻量形象。"""
from pathlib import Path
import argparse
import numpy as np
from PIL import Image, ImageDraw, ImageFilter


def prepare(source: Path, destination: Path):
    image = Image.open(source).convert('RGB')
    pixels = np.asarray(image)
    # 仅去除与画布边缘连通的浅色区域，保留衣裙内部的白色。
    background = (pixels.min(axis=2) > 242) & (pixels.max(axis=2).astype(int) - pixels.min(axis=2) < 16)
    mask = Image.fromarray(np.where(background, 255, 0).astype('uint8')).copy()
    ImageDraw.floodfill(mask, (0, 0), 128)
    connected = np.asarray(mask) == 128
    # 原图脚底的浅灰投影不属于角色，透明桌面上不保留白色底座。
    ground = (np.indices(background.shape)[0] > image.height * .95) & (pixels.min(axis=2) > 150) & (pixels.max(axis=2).astype(int) - pixels.min(axis=2) < 38)
    alpha = Image.fromarray(np.where(connected | ground, 0, 255).astype('uint8')).copy()
    # 去掉未与角色主体连接的小白点，保留细发丝和裙边。
    ImageDraw.floodfill(alpha, (image.width // 2, int(image.height * .45)), 128)
    alpha = Image.fromarray(np.where(np.asarray(alpha) == 128, 255, 0).astype('uint8'))
    # 收紧半个像素的白边，再轻微软化边缘，缩小后避免白色光圈。
    alpha = alpha.filter(ImageFilter.MinFilter(3)).filter(ImageFilter.GaussianBlur(.3))
    image = image.convert('RGBA')
    image.putalpha(alpha)
    image = image.crop(alpha.getbbox())
    image.thumbnail((480, 704), Image.Resampling.LANCZOS)
    canvas = Image.new('RGBA', (512, 768))
    canvas.alpha_composite(image, ((512 - image.width) // 2, 740 - image.height))
    canvas.save(destination, 'WEBP', lossless=True, method=6)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    args.destination.mkdir(parents=True, exist_ok=True)
    for name, output in [('q', 'chibi'), ('q-wave', 'chibi-wave'), ('mature', 'mature'), ('mature-wave', 'mature-wave')]:
        prepare(args.source / (name + '.png'), args.destination / (output + '.webp'))
