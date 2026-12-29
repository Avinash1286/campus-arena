# Campus Arena

An independent game project built on the full [Thapathali Campus Passport](https://github.com/baduneev/thapathali-campus-passport/tree/70779fbee211943a2059b027eb21acd8c05b8f1a) foundation by Neev Badu and contributors. Campus Arena is a working title. The first local build includes a new menu, free exploration and the ten-stamp Passport game. Multiplayer is [planned](docs/ROADMAP.md).

## Start here

The workspace already has a local Python environment and generated files. Run `npm start` in this folder and open [the local menu](http://127.0.0.1:3001/) on the machine running Node. The server defaults to loopback. Use `npm start -- 3100` for a different port. Another project may already occupy port 3000.

| Route | What opens |
|---|---|
| `/` | Campus Arena menu, controls and credits |
| `/walk/?at=1` | Free roam from the gate, with the original campus map and movement |
| `/passport/` | The original single-player stamp challenge |
| `/THIRD_PARTY_NOTICES.txt` | Attribution and full upstream MIT license |

Walk with WASD or the arrow keys. Drag to look, hold Shift to run and press M for the map. On touchscreens, use the left pad to walk and drag to look. The 3D view needs a WebGL 2 browser. Both modes offer the map if 3D is unavailable.

## Build on a fresh machine

Use Python 3.11 and Node.js 22 or newer. On Debian or Ubuntu install `fonts-liberation`, `fonts-noto-core` and `libfribidi0` for the signs. No npm dependencies, accounts, API keys or original checkout are needed.

```sh
python3.11 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm run build
npm test
npm start
```

On Windows use `py -3.11 -m venv .venv` and `.venv\Scripts\python.exe -m pip install -r requirements.txt` for the first two steps. The npm scripts use that local interpreter automatically.

- `npm run build` regenerates the model, movement data, offline walk, Passport files and launcher. Allow a few minutes.
- `npm run build:arena` refreshes only the menu and its illustration from the generated model.
- `npm run build -- walk game` refreshes both existing modes after a UI or rendering change.
- `npm test` checks the tracked files, static server, generated menu, attribution and walking rules. Run `npm run test:game` and `npm run test:walk` for additional browser suites on a machine with a GPU.
- `npm run start:passport -- 3100` runs the original standalone Passport server.

The Linux build can produce a different model key from the precomputed visibility data. The renderer falls back to drawing more geometry. See [architecture](docs/ARCHITECTURE.md) and [modelling](docs/MODELLING.md) for details.

## Source and rights

The first local commit preserves all 113 tracked files from upstream revision `70779fbee211943a2059b027eb21acd8c05b8f1a`. No remote or publishing service is configured. The repository includes the original buildings, campus layout, emblems, wall paintings and photo-derived artwork. The menu illustration is a stylized view of the generated model. Its framing and lighting have no effect on the walk.

Read [permissions and the request template](docs/PERMISSIONS.md) before distributing any build, game footage or repository. Clearance for excluded material is pending. The original [MIT license](LICENSE), [rights exclusions](NOTICE.md) and [attribution](THIRD_PARTY_NOTICES.txt) are retained. This project is unofficial.

The [archived upstream README](docs/upstream/README.md) and related upstream documents describe the original project. Use [this project's release checklist](docs/PUBLISHING.md) for Campus Arena.
