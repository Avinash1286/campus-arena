"""Render the launcher diorama from the same model as the walk."""
import json

import cv2
import numpy as np
from PIL import Image


def _camera(azimuth, elevation):
    a, e = np.radians([azimuth, elevation])
    right = [np.cos(a), 0, -np.sin(a)]
    eye = [np.sin(a) * np.cos(e), np.sin(e), np.cos(a) * np.cos(e)]
    return np.array([right, np.cross(right, eye), eye], dtype='f')


def _spans(lo, hi):
    """Expand half-open scanline intervals into (owner, coordinate) pairs."""
    start = np.ceil(lo).astype('i')
    count = np.ceil(hi).astype('i') - start
    owner = np.repeat(np.arange(len(start), dtype='i'), count)
    offset = start + count - count.cumsum(dtype='i')
    return owner, offset[owner] + np.arange(len(owner), dtype='i')


def _raster(points, faces, camera, width):
    """Orthographic Z-buffer. Interpolate across scanlines in batches in NumPy."""
    projected = points @ camera.T
    scale = (width - 4) / np.ptp(projected[:, 0])
    origin = projected[:, :2].min(axis=0) - 2 / scale
    projected[:, :2] = (projected[:, :2] - origin) * scale
    height = int(projected[:, 1].max()) + 3
    depth = np.full(width * height, -np.inf, 'f')
    index = np.full(width * height, -1, 'i')
    for first in range(0, len(faces), 20000):
        tri = projected[faces[first:first + 20000]]
        order = np.argsort(tri[:, :, 1], axis=1)
        a, b, c = np.take_along_axis(tri, order[:, :, None], axis=1).transpose(1, 2, 0)
        row, y = _spans(a[1], c[1])
        top, middle, bottom = a[:, row], b[:, row], c[:, row]

        def edge(p, q):
            t = (y.astype('f') - p[1]) / (q[1] - p[1])
            return p[0] + t * (q[0] - p[0]), p[2] + t * (q[2] - p[2])

        x0, z0 = edge(top, bottom)
        upper = y < middle[1]
        x1, z1 = edge(np.where(upper, top, middle), np.where(upper, middle, bottom))
        line, x = _spans(np.minimum(x0, x1), np.maximum(x0, x1))
        slope = np.divide(z1 - z0, x1 - x0, where=x0 != x1, out=np.zeros_like(z0))
        z = z0[line] + (x.astype('f') - x0[line]) * slope[line]
        pixel = y[line] * width + x
        np.maximum.at(depth, pixel, z)
        front = depth[pixel] == z
        index[pixel[front]] = first + row[line[front]]
    return depth.reshape(height, width), index.reshape(height, width), origin, scale


def render(model_dir, destination):
    """Save a transparent WebP cutout with directional shadows and mint lighting."""
    # Omit distant streets, the horizon plane and the artwork on the street wall.
    groups = json.loads((model_dir / 'groups.json').read_text(encoding='utf-8'))
    omit = ('Context', 'Street edge', 'Street footpath', 'Wall paintings', 'Campus emblem',
            'Saraswati Temple · tiled')
    keep = np.repeat([not name.startswith(omit) for name, *_ in groups], [g[3] for g in groups])
    with np.load(model_dir / 'display.npz') as model:
        faces = model['faces'][keep]
        used, faces = np.unique(faces, return_inverse=True)
        faces = faces.reshape(-1, 3)
        points = model['vertices'][used] * 665
        colors = model['colors'][used]
    # Trim the entrance road to the diorama's base. These coordinates are
    # relative to the model centre (759, 512) in plan units.
    front = (abs(points[:, 0] + 50) < 98) & (points[:, 2] > 346)
    points[front, 2] = 346
    points[:, 1] *= 1.48  # Make the facades legible at small screen sizes.
    camera = _camera(41, 35)
    sun = _camera(95, 35)
    depth, index, origin, scale = _raster(points, faces, camera, 2048)
    shadow, _, offset, factor = _raster(points, faces, sun, 1536)

    # Back-project the visible pixels into the light's depth buffer.
    y, x = np.nonzero(index >= 0)
    hit = index[y, x]
    uv = np.column_stack((x, y)).astype('f') / scale + origin
    world = np.column_stack((uv, depth[y, x])) @ camera
    q = world @ sun.T
    sx, sy = np.rint((q[:, :2] - offset) * factor).astype('i').T
    visibility = np.zeros_like(depth)
    visibility[y, x] = q[:, 2] > shadow[sy, sx] - 1.35
    light = cv2.GaussianBlur(visibility, (0, 0), 1.45)[y, x]

    # The model uses double-sided triangles. Orient every normal towards the viewer.
    a, b, c = points[faces].transpose(1, 0, 2)
    normal = np.cross(b - a, c - a)
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-6)
    normal[normal @ camera[2] < 0] *= -1
    diffuse = np.maximum(normal @ sun[2], 0)[hit]
    up = np.clip(normal[:, 1], 0, 1)[hit]
    value = colors[faces[:, 0]].mean(axis=1).astype('f')[hit] / 255
    elevation = world[:, 1]
    roof = (elevation > 21) & (up > .7)
    base = elevation < 2
    tone = (.10 + .66 * value + .22 * roof) * (.56 + .19 * up + .76 * diffuse * light)
    tone[base] *= .78
    # Recesses darken where neighbouring surfaces rise towards the camera.
    blur = cv2.GaussianBlur(np.where(index >= 0, depth, -1000), (0, 0), 4.0)
    occlusion = np.clip((blur[y, x] - depth[y, x]) / 16, -.20, 1)
    tone *= 1 - .32 * occlusion
    # Pick out a thin contrasting line around the cut edge of the base.
    edge = elevation < -3
    tone[edge] = .27 + .09 * diffuse[edge] + elevation[edge] * .008
    tone[(elevation < -12) & (elevation > -14.8)] = .72

    palette = np.array([[3, 18, 24], [10, 55, 60], [24, 104, 104],
                        [69, 166, 149], [147, 219, 187], [221, 255, 217]])
    image = np.zeros((*depth.shape, 4), 'uint8')
    for channel, stops in enumerate(palette.T):
        image[y, x, channel] = np.interp(tone, np.linspace(0, 1.2, len(stops)), stops)
    image[y, x, 3] = 255
    result = Image.fromarray(image)
    result = result.resize((1600, round(result.height * 1600 / result.width)), Image.Resampling.LANCZOS)
    result.save(destination, quality=93, method=4)
