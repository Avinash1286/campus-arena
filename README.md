# Campus Arena

An independent game project built on the full [Thapathali Campus Passport](https://github.com/baduneev/thapathali-campus-passport/tree/70779fbee211943a2059b027eb21acd8c05b8f1a) foundation by Neev Badu and contributors.

## Play a duel

Open [Campus Arena](https://campus-arena-duels.abinashyadav3-141.chatgpt.site/) in a browser. Enter an optional nickname, select **Create room**, then **Copy link**. Send the room link to one friend. They can open it and choose **Join duel** or use **Join room** with the eight-character code. When both players select **Ready up**, the game counts down from three. Anyone with the code can take a vacant seat.

Start on the basketball court and explore the entire campus. Each player has 100 shield. Four pulse hits earn a tag. After a tag you respawn in three seconds with two seconds of protection, which ends early if you shoot. First to five tags or the higher score after three minutes wins. Equal scores at the buzzer are a draw. Both players can choose **Rematch**.

| Action | Keyboard and mouse | Touchscreen |
| --- | --- | --- |
| Move and sprint | WASD and Shift | Left pad, push fully to sprint |
| Aim | Click into the view, move the mouse | Drag in the view |
| Fire | Hold left click or Space | Hold Fire |
| Reload | R | Tap ammo |
| Leave | Esc to free the pointer, then menu | Open the menu |

The 3D setting uses the full campus geometry with simplified colors. Auto uses Lite on software graphics. Lite shares the same movement map with a simpler, shorter view. Pulses use approximate heights over the original collision footprints. If a connection drops, the server holds the seat for 20 seconds after detecting it. Return in the same tab to reclaim it. An explicit leave frees the seat and resets the match.

## Local play

Run `npm start` in a built checkout and open [the local menu](http://127.0.0.1:3001/). For two devices on a trusted network, run `npm run lan` and use the printed LAN address. This listens on all IPv4 interfaces. Use `npm start -- 3100` for a different local port. Rooms are separate on each server.

| Route | What opens |
|---|---|
| `/` | 1v1 room creation, joining, controls and credits |
| `/walk/?at=1` | Free roam from the gate, with the original campus map and movement |
| `/passport/` | The original single-player stamp challenge |
| `/THIRD_PARTY_NOTICES.txt` | Attribution and full upstream MIT license |

In solo modes, walk with WASD or the arrow keys. Drag to look, hold Shift to run and press M for the map. On touchscreens, use the left pad to walk and drag to look. The 3D view needs a WebGL 2 browser. Both modes offer the map if 3D is unavailable.

## Build on a fresh machine

Use Python 3.11 and Node.js 22.13 or newer. On Debian or Ubuntu install `fonts-liberation`, `fonts-noto-core` and `libfribidi0` for the signs. Local play needs no accounts or API keys.

```sh
python3.11 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm ci
npm run build
npm test
npm start
```

On Windows use `py -3.11 -m venv .venv` and `.venv\Scripts\python.exe -m pip install -r requirements.txt` for the first two steps. The npm scripts use that local interpreter automatically.

- `npm run build` regenerates the model, movement data, offline walk, Passport files and launcher. Allow a few minutes.
- `npm run build:arena` regenerates the menu, multiplayer client, collision data and binary mesh from the existing model.
- `npm run build -- walk game` refreshes both existing modes after a UI or rendering change.
- `npm test` checks the tracked files, server, generated menu, attribution, walking rules, duel simulation, WebSockets and the hosted room protocol. Run `npm run test:game` and `npm run test:walk` for additional browser suites on a machine with a GPU.
- `npm run build:site` packages an existing full build with the Worker and D1 schema. See [publishing](docs/PUBLISHING.md).
- `npm run start:passport -- 3100` runs the original standalone Passport server.

The Linux build can produce a different model key from the precomputed visibility data. The renderer falls back to drawing more geometry. See [architecture](docs/ARCHITECTURE.md) and [modelling](docs/MODELLING.md) for details.

## Source and rights

The first local commit preserves all 113 tracked files from upstream revision `70779fbee211943a2059b027eb21acd8c05b8f1a`. The independent game is deployed to Sites. The upstream checkout and its remote are separate. The repository includes the original buildings, campus layout, emblems, wall paintings and photo-derived artwork. The menu illustration is a stylized view of the generated model. Its framing and lighting have no effect on the walk.

The project owner confirmed permission for the public full-map browser release. See [permissions](docs/PERMISSIONS.md) for future uses. The original [MIT license](LICENSE), [rights exclusions](NOTICE.md) and [attribution](THIRD_PARTY_NOTICES.txt) are retained. This project is unofficial.

The [archived upstream README](docs/upstream/README.md) and related upstream documents describe the original project. Use [this project's release checklist](docs/PUBLISHING.md) for Campus Arena.
