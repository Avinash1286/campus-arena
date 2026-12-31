"""Precompute skylight and the first diffuse bounce for the fixed sun.

Each volume sample gathers light arriving from the sphere around it. Dynamic
materials, direct shadows, reflections and characters stay in the renderer.
"""
import gzip
import hashlib
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import time

import numpy as np

from campus.paths import MODEL, ROOT

SRC = Path(__file__).with_suffix('.cpp')
DIMS = (320, 208, 11)
SAMPLES = 48


def compile_baker(binary):
    # A compiler on PATH can be a developer-tools stub or lack C++17 headers.
    # Probe the toolchain separately so errors in daylight.cpp still fail the build.
    probe = b'#include <algorithm>\nint main(){return std::clamp(0, 0, 1);}\n'
    for name in ('g++', 'clang++', 'c++'):
        compiler = shutil.which(name)
        if not compiler:
            continue
        for options in (['-fopenmp'], []):
            command = [compiler, '-std=c++17', '-O3', *options, '-o', str(binary)]
            try:
                result = subprocess.run(command + ['-x', 'c++', '-'], input=probe, capture_output=True)
            except OSError as error:
                print(f'{compiler}: {error}', file=sys.stderr)
                break
            if result.returncode == 0:
                subprocess.run(command + [str(SRC)], check=True)
                return True
        else:
            print(f'{compiler}: {result.stderr.decode(errors="replace").strip()}', file=sys.stderr)
    return False


def bake(destination):
    model = MODEL / 'display.npz'
    # Hash the mesh data only. Compressed NPZ headers can change on a fresh build.
    with np.load(model) as display:
        vertices = display['vertices'] * 665 + np.array([759, 0, 512], 'f')
        faces, colors = display['faces'], display['colors']
    digest = hashlib.sha256(SRC.read_bytes() + Path(__file__).read_bytes())
    for part in (vertices, faces, colors):
        digest.update(part.tobytes())
    cache = ROOT / 'build' / 'probes'
    cache.mkdir(exist_ok=True)
    target = cache / (digest.hexdigest()[:16] + '.bin')
    if not target.exists():
        binary = cache / ('bake.exe' if sys.platform == 'win32' else 'bake')
        if compile_baker(binary):
            trace(binary, vertices, faces, colors, target)
        else:
            # Retain a working static-shadow renderer on machines with no C++ compiler.
            print('No working C++17 compiler. Using uniform ambient light.')
            destination.write_bytes(gzip.compress(struct.pack('<III4B', 1, 1, 1, 40, 40, 40, 200), mtime=0))
            return
    shutil.copyfile(target, destination)


def trace(binary, vertices, faces, colors, target):
    start = time.perf_counter()
    p = vertices[faces]
    # Skip detail below a few square centimeters and the perimeter panorama.
    area = np.linalg.norm(np.cross(p[:, 1] - p[:, 0], p[:, 2] - p[:, 0]), axis=1)
    keep = (area > .32) & (p[:, :, 1].max(1) > -.5)
    p = p[keep]
    rgb = (colors[faces[keep]].mean(1) / 255) ** 2.2
    data = np.concatenate((p.reshape(-1, 9), rgb), 1).astype('f')
    header = struct.pack('=5I', *DIMS, SAMPLES, len(data))
    print(f'Baking {np.prod(DIMS):,} probes, {SAMPLES} samples each, {len(data):,} faces', flush=True)
    result = subprocess.run([str(binary)], check=True, input=header + data.tobytes(),
                            stdout=subprocess.PIPE, env=dict(os.environ, OMP_NUM_THREADS='4'))
    values = np.frombuffer(result.stdout, 'f').reshape(*reversed(DIMS), 4)
    # Restrict filtering to horizontal neighbours so shade stays under awnings.
    for axis in (1, 2, 1, 2):
        pad = [(0, 0)] * values.ndim
        pad[axis] = (1, 1)
        padded = np.pad(values, pad, mode='edge')
        dim = np.arange(values.shape[axis])
        values = (values * 2 + padded.take(dim, axis) + padded.take(dim + 2, axis)) * .25
    quantized = np.round(values.clip(0, 1) * 63).astype('uint8') * 4
    packed = struct.pack('<III', *DIMS) + quantized.tobytes()
    target.write_bytes(gzip.compress(packed, compresslevel=9, mtime=0))
    print(f'Daylight baked in {time.perf_counter()-start:.1f}s, {target.stat().st_size//1024} KiB', flush=True)


if __name__ == '__main__':
    bake(ROOT / 'dist' / 'arena' / 'daylight.bin')
