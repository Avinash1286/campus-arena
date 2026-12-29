"""Build Campus Arena, the campus model, the offline walk and Passport.

    python build.py          everything, including duels and both solo modes
    python build.py arena    rebuild duels and the launcher from an existing campus
    python build.py game     only the game page, after a change in src/game or src/walk
    python build.py glb      also write the model as build/model/campus.glb
"""
import os, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STAGES = {'model': 'campus.build', 'world': 'walk.world', 'walk': 'walk.build', 'game': 'game.build', 'arena': 'arena.build', 'glb': 'campus.export'}


def main():
    wanted = sys.argv[1:] or ['model', 'world', 'walk', 'game', 'arena']
    unknown = set(wanted) - set(STAGES)
    if unknown:
        raise SystemExit(f"Unknown stage: {', '.join(sorted(unknown))}. Choose from {', '.join(STAGES)}.")
    # Each stage gets its own process, because the model is drawn into module-level lists.
    env = dict(os.environ, PYTHONPATH=str(ROOT / 'src'), PYTHONIOENCODING='utf-8')
    for stage in STAGES:
        if stage in wanted:
            print(f'== {stage}', flush=True)
            subprocess.run([sys.executable, '-m', STAGES[stage]], cwd=ROOT, env=env, check=True)


if __name__ == '__main__':
    main()
