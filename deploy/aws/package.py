"""Package a matching game host or the separate optional Free roam voice service."""
import argparse
import hashlib
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FILES = (
    "server/*.js", "src/arena/*.js", "src/walk/core.js",
    "dist/arena/world.json", "tools/serve-arena.js", "package.json",
    "node_modules/ws/package.json", "node_modules/ws/index.js",
    "node_modules/ws/lib/*.js", "node_modules/ws/LICENSE",
    "deploy/aws/arena.service", "deploy/aws/arena-proxy.service",
    "deploy/aws/Caddyfile", "deploy/aws/configure.sh",
)
VOICE_FILES = (
    "build/release/roam.cjs", "deploy/aws/arena-voice.service",
    "deploy/aws/Caddyfile", "deploy/aws/configure.sh",
)


def package(voice_only=False):
    paths = []
    for pattern in VOICE_FILES if voice_only else FILES:
        found = sorted(ROOT.glob(pattern))
        if not found:
            raise FileNotFoundError(pattern)
        for item in found:
            if not item.is_file() or item.resolve() != item:
                raise ValueError(f"Expected a regular release file at {item}")
            paths.append(item)
    out = ROOT / "build" / "release"
    out.mkdir(exist_ok=True, parents=True)
    if out.resolve() != out:
        raise ValueError("Unexpected linked output directory")
    target = out / ("voice.tar.gz" if voice_only else "game.tar.gz")
    if target.is_symlink():
        raise ValueError("Unexpected linked output file")
    with tarfile.open(target, "w:gz") as archive:
        for item in paths:
            archive.add(item, arcname=item.relative_to(ROOT).as_posix())
    print(hashlib.sha256(target.read_bytes()).hexdigest(), target.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--voice-only", action="store_true", help="package the output of npm run build:voice")
    package(parser.parse_args().voice_only)
