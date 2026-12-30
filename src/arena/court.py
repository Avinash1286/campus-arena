"""Arena collision surfaces matching campus/grounds/court.py, in plan units."""
from math import cos, hypot, pi, radians, sin

X, Z = 361, 446


def slabs():
    """Return the paved apron and the concrete playing surface, excluding paint."""
    angle = radians(-1)
    return [[X, Z, 49.5, 90.5, cos(angle), sin(angle), .93],
            [X, Z, 45, 84, 1, 0, 1.27]]


def aerial():
    """Return finite-height prisms for the two baskets, leaving the nets open."""
    parts = []

    def box(z, w, d, bottom, top):
        parts.append(dict(shape=[X, z, w / 2, d / 2, 1, 0], bottom=bottom, top=top))

    def brace(z0, y0, z1, y1, width, count):
        # A pitched square strut becomes short overlapping prisms. Project
        # the cross section onto both axes to cover the joins between steps.
        dz, dy = (z1 - z0) / count, (y1 - y0) / count
        scale = width / hypot(dz, dy)
        depth, pad = abs(dz) + dy * scale, abs(dz) * scale / 2
        for i in range(count):
            box(z0 + (i + .5) * dz, width, depth, y0 + i * dy - pad, y0 + (i + 1) * dy + pad)

    for side in (1, -1):
        post, board = Z - side * 83, Z - side * 73
        # The post and low tie already belong to the walking collision map.
        brace(post - side * 5, 1.2, post, 15.2, .52, 10)
        brace(post, 20.45, board, 25.68, .33, 10)
        brace(post, 16.38, board, 19.17, .32, 6)
        box((post + board) / 2, .84, 10, 20.03, 20.98)
        box(board, 11, .36, 19, 25.85)
        box(board + side * .21, 10.43, .1, 19.3, 25.57)
        box(board + side * .48, 1.08, .96, 19.94, 20.29)

        # Each tangent box covers two of the visible ring's 24 facets.
        # The open bore admits a grenade falling through the basket.
        inner, outer = 1.34 * cos(pi / 12), 1.53
        radius = (inner + outer) / 2
        for i in range(12):
            c, s = cos(i * pi / 6), sin(i * pi / 6)
            shape = [X + c * radius, board + side * 2 + s * radius,
                     (outer - inner) / 2, outer * sin(pi / 12), c, s]
            parts.append(dict(shape=shape, bottom=20.1, top=20.3))
    return parts
