"""Assemble the local launcher alongside the original walk and Passport builds."""
import shutil
from pathlib import Path

from campus.paths import MODEL, ROOT
from arena.overview import render

HERE = Path(__file__).parent
OUT = ROOT / 'dist' / 'arena'


def main():
    if not (MODEL / 'display.npz').exists():
        raise SystemExit('Run python build.py once to generate the campus before rebuilding the menu.')
    OUT.mkdir(parents=True, exist_ok=True)
    for name in ('index.html', 'style.css', 'favicon.svg'):
        shutil.copyfile(HERE / name, OUT / name)
    shutil.copyfile(ROOT / 'THIRD_PARTY_NOTICES.txt', OUT / 'THIRD_PARTY_NOTICES.txt')
    render(MODEL, OUT / 'overview.webp')
    print(f'Campus Arena menu built in {OUT.relative_to(ROOT)}')


if __name__ == '__main__':
    main()
