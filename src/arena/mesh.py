"""Pack static scenery for the arena's WebGL renderer."""
import gzip
import json
import struct

import numpy as np

from walk import materials


def camera_grid(model_dir):
    """Bake scenery that can sit between a third-person camera and the player.

    The walker's solids intentionally omit many awnings, trunks, and facade
    details. Intersect the display mesh with sixteen horizontal planes and
    store a two-unit column's occupied heights as one bit mask. This is
    strictly for the camera. The same data fits in both client and Worker.
    """
    with np.load(model_dir / 'display.npz') as model:
        points = model['vertices'] * 665 + np.array([759, 0, 512], 'f')
        tri = points[model['faces']]
    low, high = tri[:, :, 1].min(1), tri[:, :, 1].max(1)
    area = np.linalg.norm(np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]), axis=1)
    keep = (low < 36) & (high >= 4) & (area > .25)
    tri, low, high = tri[keep], low[keep], high[keep]
    # The campus plus room for the longest camera arm outside the fence.
    x0, z0, width, height, step = 108, 84, 648, 450, 2
    mask = np.zeros(width * height, dtype=np.uint16)
    for layer in range(16):
        y = 4 + layer * step
        section = tri[(low <= y) & (high > y)]
        above = section[:, :, 1] > y
        # The lone vertex on one side of the cut joins two on the other.
        lone = (above == (above.sum(1) == 1)[:, None]).argmax(1)
        row = np.arange(len(section))
        a = section[row, lone]

        def crossing(b):
            t = ((y - a[:, 1]) / (b[:, 1] - a[:, 1]))[:, None]
            return (a + (b - a) * t)[:, [0, 2]]

        start = crossing(section[row, (lone + 1) % 3])
        delta = crossing(section[row, (lone + 2) % 3]) - start
        count = 1 + np.ceil(np.linalg.norm(delta, axis=1) / (step * .5)).astype('i')
        owner = np.repeat(row, count)
        local = np.arange(len(owner)) - (count.cumsum() - count)[owner]
        t = local / np.maximum(1, count[owner] - 1)
        x, z = (start[owner] + delta[owner] * t[:, None]).T
        u = np.floor((x - x0) / step).astype('i')
        v = np.floor((z - z0) / step).astype('i')
        inside = (u >= 0) & (u < width) & (v >= 0) & (v < height)
        mask[v[inside] * width + u[inside]] |= 1 << layer
    cells = np.flatnonzero(mask)
    encoded = (np.diff(cells, prepend=0) << 16) + mask[cells]
    return dict(x0=x0, z0=z0, width=width, height=height, step=step, data=encoded.tolist())


def _court_colors(colors, groups):
    # Make the linework and the orange robot readable on the bright spawn court.
    # Use the original paint colours from campus/grounds/court.py as selectors.
    for name, start, count, _ in groups:
        if name.startswith('Basketball court'):
            section = colors[start:start + count]
            for old, new in [('dad6cb', '618c91'), ('adc5bd', '2d7178'),
                             ('8b9fa7', 'f0ede1'), ('e0bf87', 'e5ef96')]:
                mask = np.all(section == list(bytes.fromhex(old)), axis=1)
                section[mask] = list(bytes.fromhex(new))


def _deltas(numbers):
    """Separate little-endian byte planes so runs of small deltas compress well."""
    values = np.diff(numbers.ravel(), prepend=np.int32(0)).astype('<i4')
    return values.view('u1').reshape(-1, 4).T.tobytes()


def _canopy(vertices, faces, colors, surface, destination):
    """Pack the inherited tree clusters into compact instancing attributes.

    Two tangent vectors retain each leaf cluster's crown orientation. Sorting
    is deliberately skipped so each instance can be tested in one draw.
    """
    points, tint, _, info = materials.leaves(vertices, faces, colors, surface)
    quads = points.reshape(-1, 4, 3) * 665
    origin = quads.mean(axis=1)
    axis_u = (quads[:, 1] - quads[:, 0]) * .5
    axis_v = (quads[:, 3] - quads[:, 0]) * .5
    scale = np.array([32., 128., 32.])
    compact = np.rint(origin * scale)
    assert abs(compact).max() < 32768
    buf = np.empty((len(origin), 16), dtype='u1')
    buf[:, :6] = compact.astype('<i2').view('u1')
    buf[:, 6:9] = np.rint(axis_u * 28).clip(-127, 127).astype('i1').view('u1')
    buf[:, 9:12] = np.rint(axis_v * 28).clip(-127, 127).astype('i1').view('u1')
    buf[:, 12:15] = tint[::4]
    buf[:, 15] = info[::4, 1]
    raw = struct.pack('<4sI', b'LEF1', len(buf)) + buf.tobytes()
    destination.write_bytes(gzip.compress(raw, compresslevel=5, mtime=0))


def export(model_dir, destination):
    """Write one gzip stream with a header, draw bounds, XYZ, RGB and indices."""
    groups = json.loads((model_dir / 'groups.json').read_text(encoding='utf-8'))
    with np.load(model_dir / 'display.npz') as model:
        points = model['vertices'] * 665 + np.array([759, 0, 512], 'f')
        faces = model['faces']
        colors = model['colors']
        surface = materials.assign(model['vertices'], faces, colors, model['kind'], groups, model['smooth'])
        # A curved crown has upward faces as well as vertical ones. The
        # original walk assigns the upper ones grass, which stretches a
        # ground texture over those facets. Label them consistently here.
        for name, start, count, _ in groups:
            if not name.startswith(materials.GREEN + ('Street edge · railings',)):
                continue
            part = surface[start:start + count, 0]
            section = colors[start:start + count]
            part[part == materials.GRASS] = materials.FOLIAGE
            wood = [list(bytes.fromhex(c)) for c in ('5e4d3d', '665444', '604532', '5a422d', '715941')]
            for color in wood:
                part[(section == color).all(axis=1)] = materials.BARK
        _canopy(model['vertices'], faces, colors, surface, destination.with_name('canopy.bin'))
    for name, offset, size, _ in groups:
        if name.startswith('Basketball court'):
            part = surface[offset:offset + size, 0]
            part[np.isin(part, [materials.CONCRETE, materials.PLAIN])] = 16
    _court_colors(colors, groups)

    # Separate fine trim from large structures. A distant chunk can lose its
    # railings and tiny details without dropping a whole building or road.
    tri = points[faces]
    lo, hi = tri.min(axis=1), tri.max(axis=1)
    cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
    size = np.minimum((hi - lo).max(axis=1), np.sqrt(4 * np.linalg.norm(cross, axis=1)))
    reach = np.select([size < 1.2, size < 3, size < 7], [115, 235, 430], default=3600)
    # Keep complete artwork together as the viewer approaches a mural.
    mural = np.repeat([name.startswith(('Wall paintings', 'Study shelter', 'Campus emblem'))
                       for name, *_ in groups], [g[3] for g in groups])
    reach[mural] = 235
    cell = np.floor((lo + hi) / (2 * 48)).astype('i')
    key = np.column_stack((reach, cell[:, 0], cell[:, 2]))
    order = np.lexsort(key.T[::-1])
    key = key[order]
    start = np.r_[0, 1 + np.flatnonzero((key[1:] != key[:-1]).any(axis=1))]
    count = np.diff(np.r_[start, len(order)])
    low = np.minimum.reduceat(lo[order], start, axis=0)
    high = np.maximum.reduceat(hi[order], start, axis=0)
    chunks = np.column_stack((start * 3, count * 3, (low + high) / 2,
                              (high - low) / 2 + .1, key[start, 0])).astype('<f4')

    # First-use order improves the GPU vertex cache and keeps index deltas small.
    indices = faces[order].ravel()
    used, first = np.unique(indices, return_index=True)
    used = used[first.argsort()]
    remap = np.empty(len(points), 'i')
    remap[used] = np.arange(len(used))
    xyz = np.rint(points[used] * 1024).astype('i')
    with destination.open('wb') as out, gzip.GzipFile(fileobj=out, filename='', mode='wb',
                                                      mtime=0, compresslevel=6) as stream:
        stream.write(struct.pack('<4sIII', b'CAR2', len(chunks), len(used), len(indices)))
        stream.write(chunks.tobytes())
        for axis in xyz.T:
            stream.write(_deltas(axis))
        stream.write(colors[used].tobytes())
        stream.write(surface[used].tobytes())
        stream.write(_deltas(remap[indices]))
