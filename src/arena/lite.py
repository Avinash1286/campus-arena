"""Bake ground colour and sun visibility from the real mesh for the canvas renderer.

A 1 texel/unit overview covers the campus. The inset around the painted
courts gets 4 texels/unit. Both views refer to the same physical coordinates.
"""
import gzip
import json
import shutil
import struct
import subprocess
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

from arena.mesh import _court_colors
from arena.overview import _raster
from campus.paths import MODEL, ROOT, TEXTURES


def _project(points, faces, matrix, width):
    used, index = np.unique(faces, return_inverse=True)
    return _raster(points[used], index.reshape(-1, 3), np.array(matrix, 'f'), width)


def bake(destination):
    groups = json.loads((MODEL / 'groups.json').read_text('utf8'))
    with np.load(MODEL / 'display.npz') as model:
        points = model['vertices'] * 665 + np.array([759, 0, 512], 'f')
        faces = model['faces']
        colors = model['colors']
    _court_colors(colors, groups)
    sky(destination.with_name('ridge.webp'))
    # Ignore the extra horizon plane far outside the walkable outline.
    ok = ((points[:, 0] > 0) & (points[:, 2] > 0) &
          (points[:, 0] < 1536) & (points[:, 2] < 1024))
    faces = faces[ok[faces].all(1)]
    shadow, _, offset, unit = _project(points, faces, [[1, 1.12, 0], [0, -.57, 1], [0, 1, 0]], 3072)
    _scenery(destination.with_name('lite.bin'), points, faces, colors, shadow, offset, unit)
    ground = faces[(points[faces, 1] < 4.65).all(1)]
    depth, ids, origin, scale = _project(points, ground, [[1, 0, 0], [0, 0, 1], [0, 1, 0]], 4096)
    palette = np.vstack([colors[ground[:, 0]], [123, 143, 116]]).astype('f')
    image = np.zeros((*ids.shape, 3), 'uint8')
    # Windows OpenCV builds can fail to open paths containing non-ASCII characters.
    tarmac = np.frombuffer((TEXTURES / 'tarmac.jpg').read_bytes(), dtype='uint8')
    wear = cv2.imdecode(tarmac, cv2.IMREAD_GRAYSCALE)
    wear = cv2.resize(wear, (169, 169), interpolation=cv2.INTER_AREA).astype('f')
    wear = np.clip((wear - wear.mean()) / max(1., wear.std()), -2.5, 2.5)
    rng = np.random.default_rng(747)
    for start in range(0, len(ids), 128):
        section = slice(start, start + 128)
        height = np.maximum(depth[section], -3.)
        y, x = np.indices(height.shape)
        y += start
        xx, zz = x.astype('f') / scale + origin[0], y.astype('f') / scale + origin[1]
        seen = cv2.remap(shadow, (xx + height * 1.12 - offset[0]) * unit,
                         (zz - height * .57 - offset[1]) * unit, cv2.INTER_NEAREST, borderValue=-99)
        sun = cv2.GaussianBlur((seen < height + .32).astype('f'), (7, 7), 1.35)
        diffuse = palette[ids[section]]
        tint = np.array([.52, .664, .78], 'f') + sun[:, :, None] * [.52, .39, .229]
        dirt = wear[y % 169, x % 169] * .039 + rng.normal(0, .02, y.shape)
        image[section] = (diffuse * tint * (1 + dirt[:, :, None])).clip(0, 255)
    # Bilinear magnification from this baked texture and mip levels created by
    # the browser keep distant paint from flickering when the player strafes.
    def sample(width, x, z, pitch):
        mat = np.array([[pitch, 0, x - origin[0]], [0, pitch, z - origin[1]]], 'f') * scale
        return cv2.warpAffine(image, mat, (width, 1024), flags=cv2.WARP_INVERSE_MAP | cv2.INTER_LINEAR,
                              borderMode=cv2.BORDER_CONSTANT, borderValue=(127, 146, 124))
    base = cv2.GaussianBlur(image, (7, 7), 1.2)
    detail = sample(1024, 233, 318, .25)
    image = base
    campus = sample(1536, 0, 0, 1)
    atlas = np.hstack([campus, detail])
    Image.fromarray(atlas).save(destination, quality=86, method=5)


def sky(destination):
    """An equirectangular valley skyline with periodic layered clouds."""
    height, width = 512, 2048
    y, x = np.indices((height, width), 'f')
    v = np.clip(1. - y / 510, 0., 1.)
    u = 2 * np.pi * (x / width - .5)
    sx = np.sin(u) * np.sqrt(1 - v*v)
    sz = -np.cos(u) * np.sqrt(1 - v*v)
    rng = np.random.default_rng(89)
    noise = rng.random((256, 256), dtype='f')
    def sample(f, a, b):
        return cv2.remap(noise, a*f, b*f, cv2.INTER_LINEAR, borderMode=cv2.BORDER_WRAP)
    def mix(a, b, factor):
        return a + (b - np.asarray(a)) * np.clip(factor, 0., 1.)[:, :, None]
    q = sx / (v + .09)
    r = sz / (v + .09)
    clouds = (sample(2, q, r) * .44 + sample(5.4, q, r) * .27 + sample(12., q, r) * .15 +
              sample(30, q, r) * .09 + sample(70, q, r) * .05)
    color = mix([255, 232, 202], [60, 127, 185], (v*1.3)**.55)
    color = mix(color, [255, 248, 239], np.clip((clouds - .47)*3.7, 0, 1) * np.minimum(1., v*4)*.86)
    solar = np.maximum(0., (-1.12*sx + v + .57*sz) / np.sqrt(1 + 1.12**2 + .57**2))
    color += (solar**14 * 45 + solar**900 * 195)[:, :, None] * [1., .81, .51]
    for j, tint in enumerate(([171, 184, 189], [121, 152, 158])):
        hill = .021 + sample(7 + 3*j, sx, sz)*.101 + sample(23, sx, sz)*.027 + sample(91, sx, sz)*.013
        color = mix(color, tint, np.clip((hill - .042*j - v)*465, 0, 1)*.93)
    Image.fromarray(color.clip(0, 255).astype('u1')).save(destination, quality=88, method=5)


def _scenery(destination, points, faces, colors, shadow, offset, unit):
    """Coalesce nearby triangles by view distance and bake fixed light into each.

    The software renderer uses a floating-point depth buffer. Keeping the
    actual windows, doorways and trees avoids large proxy boxes in Lite.
    """
    t = points[faces]
    low, high = t.min(1), t.max(1)
    n = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
    norm = np.maximum(1e-8, np.linalg.norm(n, axis=1))
    n /= norm[:, None]
    size = np.minimum((high - low).max(1), np.sqrt(norm * 4))
    keep = ((high[:, 1] > 1.45) & (size >= .87)) | ((high[:, 1] > 1.) & (norm > 12))
    # Large, almost horizontal faces at ground level are already in the atlas.
    keep &= ((high[:, 1] > 4.65) | (np.abs(n[:, 1]) < .94))
    keep &= (high - low).max(1) < 420
    faces, t, n, size, low, high = (a[keep] for a in (faces, t, n, size, low, high))
    center = t.mean(1)
    light = np.array([-1.12, 1., .57], 'f')
    cosine = n @ (light / np.linalg.norm(light))
    sample = center + n * np.sign(cosine)[:, None] * .42
    uv = np.rint((sample[:, [0, 2]] - sample[:, [1]] * light[[0, 2]] - offset) * unit).astype('i')
    depth = shadow[uv[:, 1].clip(0, len(shadow)-1), uv[:, 0].clip(0, shadow.shape[1]-1)]
    visible = np.abs(cosine) * (depth < sample[:, 1] + .33)
    diffuse = colors[faces[:, 0]].astype('f')
    daylight = np.array([.53, .615, .725], 'f') + visible[:, None] * [.765, .626, .443]
    daylight += np.abs(n[:, [1]]) * .105
    # Dark blue architectural glazing picks up light from the upper sky.
    r, g, b = diffuse.T
    glass = (r < 100) & (g > r*1.13) & (b > r*1.17) & (np.abs(n[:, 1]) < .45)
    diffuse[glass] = .57 * diffuse[glass] + [49, 61, 73]
    rgb = diffuse * daylight
    rgb = (rgb * (1.12 - .125 * np.minimum(1., rgb / 225.))).clip(2, 255).astype('u1')

    reach = np.select([size < 1.5, size < 2.8, size < 4.5, size < 7, size < 11],
                      [52, 95, 156, 245, 385], default=750)
    cell = np.floor((low + high) / 96.).astype('i')
    key = np.column_stack((cell[:, 0], cell[:, 2], reach))
    order = np.lexsort(key.T[::-1])
    key = key[order]
    starts = np.r_[0, 1 + np.flatnonzero((key[1:] != key[:-1]).any(axis=1))]
    count = np.diff(np.r_[starts, len(order)])
    start = np.minimum.reduceat(low[order], starts, axis=0)
    end = np.maximum.reduceat(high[order], starts, axis=0)
    chunks = np.column_stack((starts, count, (start + end) / 2.,
                              np.linalg.norm(end - start, axis=1) / 2. + .1,
                              key[starts, 2], np.zeros(len(starts)))).astype('<f4')
    data = np.zeros((len(faces), 24), dtype='u1')
    coords = np.rint((t - [759, 0, 512]) * [32, 256, 32]).astype('<i2')
    data[:, :18] = coords[order].view('u1').reshape(-1, 18)
    data[:, 20:23] = rgb[order]
    data[:, 23] = 255
    with destination.open('wb') as out, gzip.GzipFile(fileobj=out, filename='', mode='wb', mtime=0, compresslevel=5) as file:
        file.write(struct.pack('<4sIII', b'ALS1', len(chunks), len(data), 0))
        file.write(chunks.tobytes())
        file.write(data.T.tobytes())


def compile_raster(destination):
    node = shutil.which('node')
    if not node:
        raise SystemExit('Install Node.js 22.13 or newer and run npm ci before building the arena.')
    compiler = ROOT / 'node_modules' / 'assemblyscript' / 'bin' / 'asc.js'
    if not compiler.is_file():
        raise SystemExit('Run npm ci --include=dev to install the Lite graphics compiler.')
    subprocess.run([node, str(compiler), str(Path(__file__).with_name('raster.ts')), '--runtime', 'stub',
                    '--noAssert', '-O3', '--outFile', str(destination)], check=True)


if __name__ == '__main__':
    bake(ROOT / 'dist' / 'arena' / 'ground.webp')
