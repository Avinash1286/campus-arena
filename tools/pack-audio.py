"""Build the game-only sound sprite from the original Sound WAV takes.

Optional release utility. Run tools/pack-audio.py <private wav folder> with
Python, NumPy and ffmpeg. No continuation data is read or distributed.
"""
from pathlib import Path
import json
import subprocess
import sys
import wave

import numpy as np

RATE = 48000
base = Path(sys.argv[1])
out = Path(__file__).resolve().parents[1] / 'assets' / 'arena'
out.mkdir(exist_ok=True)
sounds = {}
silence = np.zeros((RATE // 16, 2), 'f')
bank = [silence]


def clip(name, start, end, gain=.83, file=None):
    with wave.open(str(base / ((file or name) + '.wav')), 'rb') as audio:
        assert audio.getframerate() == RATE and audio.getnchannels() == 2 and audio.getsampwidth() == 2
        audio.setpos(round(start * RATE))
        frames = audio.readframes(round((end-start) * RATE))
    data = np.frombuffer(frames, '<i2').astype('f').reshape(-1, 2)
    data /= np.max(np.abs(data)) / gain
    data[:96] *= np.linspace(0, 1, 96)[:, None]
    n = min(len(data) // 3, RATE // 12)
    data[-n:] *= np.linspace(1, 0, n)[:, None]
    return data


def add(name, data):
    sounds[name] = [round(sum(map(len, bank))/RATE, 5), round(len(data)/RATE, 5)]
    bank.extend([data, silence])


add('carbine', clip('carbine', .018, .88))
add('compact', clip('compact', .114, .56))
# Keep a single report and place a separate pump at the end.
scatter = clip('scatter', .303, 1.88)
handle = clip('rack', .223, .73, .33)
scatter[13500:13500 + len(handle)] += handle
add('scatter', scatter)
add('scout', clip('scout', .082, 1.7))
add('reload', clip('reload', .12, 1.12))
add('equip', clip('equip', .39, .89))
add('stone', clip('stone', .07, .72))
add('impact', clip('impact', .035, .48))
for i, start in enumerate([.19, .80, 1.45, 2.0]):
    add('step' + str(i), clip('steps', start, start + .43))
for i, start in enumerate([.29, 1., 1.73, 3.09]):
    foot = clip('ground', start, start + .48)
    if i == 3:
        # Bring up the quieter tread without clipping its initial peak.
        foot = .62 * np.tanh(foot * 3.35)
    add('grass' + str(i), foot)
add('click', clip('ui', .274, .58))
add('chime', clip('ui', 1.01, 1.99))
add('win', clip('win', .01, 3.17))
add('loss', clip('loss', 0., 2.58))
add('heavy', clip('heavy', .062, .65))
sidearm = clip('sidearm', .015, .57, .67)
body = clip('compact', .113, .54, .29)
sidearm[:len(body)] += body
add('sidearm', sidearm)
slide = clip('slide', .12, 1.12)
# Let the fabric texture through before the impact of the knee pads.
slide[:12000] *= 3.1
add('slide', slide)
add('jump', clip('jump', .229, .635))
add('case', clip('case', .258, .502))
add('flyby', clip('flyby', .351, .757))
add('rack', clip('rack', .211, .72))
add('bolt', clip('bolt', .019, 1.19))
add('score', clip('flag', .007, .835))
add('vest', clip('low', .109, .442))
add('land', clip('land', .026, .691))
add('out', clip('reload', .12, .54))
add('into', clip('reload', .585, 1.147))
add('pinpull', clip('pinpull', .085, .70))
add('toss', clip('toss', .236, .65))
add('bounce', clip('bounce', .09, .52))
add('shock', clip('shock', 0, 1.86))
add('smallDraw', clip('smallDraw', .094, .52))
add('belt', clip('belt', 0, 1.53))
add('pickup', clip('pickup', .187, .76))
add('pingmark', clip('pingmark', .007, .53, .39))
# Keep an uninterrupted section of the bird and wind bed. Crossfade at the loop.
air = clip('air', 0., 7.05, .81)
overlap = RATE // 2
mix = np.linspace(0, 1, overlap)[:, None]
air[-overlap:] = air[-overlap:] * (1-mix) + air[:overlap] * mix
add('air', air[overlap:])
raw = np.vstack(bank)
assert np.max(np.abs(raw)) < 1
subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-f', 'f32le', '-ar', str(RATE), '-ac', '2',
                '-i', 'pipe:0', '-map_metadata', '-1', '-c:a', 'libmp3lame', '-q:a', '2',
                str(out / 'soundbank.mp3')], input=raw.astype('<f4').tobytes(), check=True)
(out / 'cues.json').write_text(json.dumps(sounds, indent=2) + '\n', encoding='utf-8')
print(f'{len(sounds)} cues, {len(raw) / RATE:.2f} seconds')
