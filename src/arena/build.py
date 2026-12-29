"""Build the standalone duel and launcher from the shared campus model."""
import json
import shutil
from pathlib import Path

from campus.paths import MODEL, ROOT, WALK
from arena import mesh, overview

HERE = Path(__file__).parent
OUT = ROOT / 'dist' / 'arena'


def main():
    if not (MODEL / 'display.npz').exists() or not (WALK / 'world.json').exists():
        raise SystemExit('Run npm run build once to generate the campus before rebuilding the arena.')
    OUT.mkdir(parents=True, exist_ok=True)
    for pattern in ('*.js', '*.css', 'index.html', 'favicon.svg'):
        for path in HERE.glob(pattern):
            shutil.copyfile(path, OUT / path.name)
    shutil.copyfile(ROOT / 'src/walk/core.js', OUT / 'core.js')
    shutil.copyfile(ROOT / 'THIRD_PARTY_NOTICES.txt', OUT / 'THIRD_PARTY_NOTICES.txt')

    # Both peers and the server use the exact same geometry. Skip walk-only notes,
    # labels, addresses and tour destinations in the multiplayer payload.
    world = json.loads((WALK / 'world.json').read_text(encoding='utf-8'))
    keys = ['radius', 'eye', 'boxes', 'discs', 'floors', 'lawns', 'sunk', 'outline', 'roads', 'sites']
    data = {k: world[k] for k in keys}
    data['doors'] = []
    data['places'] = [dict(name=p['name'], anchor=p['anchor']) for p in world['places']
                      if p['name'] == 'Basketball court']
    (OUT / 'world.json').write_text(json.dumps(data, separators=(',', ':')), encoding='utf-8')
    mesh.export(MODEL, OUT / 'campus.bin')
    overview.render(MODEL, OUT / 'overview.webp')
    print(f'Campus Arena built in {OUT.relative_to(ROOT)}')


if __name__ == '__main__':
    main()
