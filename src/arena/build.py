"""Build the standalone duel and launcher from the shared campus model."""
import json
import shutil
import subprocess
from pathlib import Path

from campus.paths import MODEL, ROOT, WALK, TEXTURES
from arena import daylight, lite, mesh, overview

HERE = Path(__file__).parent
OUT = ROOT / 'dist' / 'arena'


def main():
    if not (MODEL / 'display.npz').exists() or not (WALK / 'world.json').exists():
        raise SystemExit('Run npm run build once to generate the campus before rebuilding the arena.')
    if not (WALK / 'cover.json').exists():
        raise SystemExit('Run python build.py world arena to refresh the arena cover heights.')
    OUT.mkdir(parents=True, exist_ok=True)
    # Catch a missing npm install or a rasterizer build error before baking the mesh and light.
    lite.compile_raster(OUT / 'raster.wasm')
    for pattern in ('*.js', '*.css', 'index.html', 'favicon.svg', 'arena.webmanifest'):
        for path in HERE.glob(pattern):
            shutil.copyfile(path, OUT / path.name)
    shutil.copyfile(ROOT / 'src/walk/core.js', OUT / 'core.js')
    shutil.copyfile(ROOT / 'server/duel.js', OUT / 'simulation.js')
    for name in ('soundbank.mp3', 'cues.json', 'greetings.json', 'players.webp', 'roam.webp', 'locals.webp', 'gear.webp', 'loadout.webp', 'battle.webp'):
        shutil.copyfile(ROOT / 'assets' / 'arena' / name, OUT / name)
    (OUT / 'materials').mkdir(exist_ok=True)
    for name in ('brick', 'concrete', 'plaster', 'grass', 'stone', 'slate', 'tarmac'):
        shutil.copyfile(TEXTURES / (name + '.jpg'), OUT / 'materials' / (name + '.jpg'))
    shutil.copyfile(ROOT / 'THIRD_PARTY_NOTICES.txt', OUT / 'THIRD_PARTY_NOTICES.txt')

    # Both peers and the server use the exact same geometry. Skip walk-only notes,
    # labels, addresses and tour destinations in the multiplayer payload.
    world = json.loads((WALK / 'world.json').read_text(encoding='utf-8'))
    keys = ['radius', 'eye', 'boxes', 'discs', 'floors', 'lawns', 'sunk', 'outline', 'roads', 'sites']
    data = {k: world[k] for k in keys}
    data['cover'] = json.loads((WALK / 'cover.json').read_text(encoding='utf-8'))
    if len(data['cover']) != len(world['boxes']) + len(world['discs']):
        raise SystemExit('Stale arena cover heights. Run python build.py world arena to refresh them.')
    # Arena-only collision details keep the walker's source map intact.
    from arena import court
    data['slabs'] = court.slabs()
    data['aerial'] = court.aerial()
    data['cameraGrid'] = mesh.camera_grid(MODEL)
    data['doors'] = []
    data['places'] = [dict(name=p['name'], anchor=p['anchor']) for p in world['places']
                      if p['name'] == 'Basketball court']
    (OUT / 'world.json').write_text(json.dumps(data, separators=(',', ':')), encoding='utf-8')
    subprocess.run(['node', ROOT / 'tools/bake-spawns.js', OUT / 'world.json'], check=True, cwd=ROOT)
    mesh.export(MODEL, OUT / 'campus.bin')
    daylight.bake(OUT / 'daylight.bin')
    overview.render(MODEL, OUT / 'overview.webp')
    lite.bake(OUT / 'ground.webp')
    print(f'Campus Arena built in {OUT.relative_to(ROOT)}')


if __name__ == '__main__':
    main()
