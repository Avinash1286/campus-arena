# Campus Arena

An independent game project built on the full [Thapathali Campus Passport](https://github.com/baduneev/thapathali-campus-passport/tree/70779fbee211943a2059b027eb21acd8c05b8f1a) foundation by Neev Badu and contributors.

For a new checkout, start with [Build on a fresh machine](#build-on-a-fresh-machine). The built-in Node server runs the game and multiplayer on the same port. See [Node hosting](docs/PUBLISHING.md#node-server) and [local capacity measurements](docs/LOCAL-RESULTS.md) for deployment planning.

## Play with friends

1. Open [Campus Arena](https://campus-arena-lovat.vercel.app/). Choose a mode and the maximum room size. For a duel, choose **Free-for-all** and **2**.
2. Enter an optional nickname and select **Create room**. Use **Copy link** to invite friends. Anyone with the link or the eight-character code can take an open seat before the round starts.
3. Friends open the link and choose **Join match**, or choose **Join room** on the home screen and paste the code or link. Wait until everyone you want to play with has joined.
4. Select the **Starting weapon** panel to preview a gun, then choose **Equip**. Everyone selects **Ready up**. At least two players are required. The three-second countdown starts as soon as everyone in the room is ready, even if there are spare seats.
5. Vote for **Rematch** at the results screen to play again. New guests can join between rounds.

### Play solo

Choose **Campus Hunt** for a single life against seven bots. Select Casual, Normal or Pro, then **Start hunt**. The bots start in different parts of the campus, patrol connected paths and investigate gunfire and running footsteps. Break their line of sight and move quietly to leave them searching your last known position. Eliminate all seven and survive to win. There is no time limit. **Hunt again** gives you a fresh layout.

To learn the controls, choose **Practice**. Pick one to seven bots and a difficulty. Practice uses the same starting areas, objectives and respawn rules as multiplayer. Both solo modes run on your device after loading the map and preserve a pending room invitation.

Choose **Morning**, **Midday**, **Overcast**, **Golden hour** or **Night** beside the sun icon or in the in-game menu. The choice stays on this device and changes the lighting immediately. Other players control their own view.

### Free roam and fullscreen

Select **Free roam** beside **Practice** to start just inside the main gate. You can explore as an unarmed third-person character and talk with seven locals. There are no opponents, pickups or time limit. Move with **WASD**, hold **Shift** to sprint, press **Space** to jump and use **C** to crouch or slide. Click to look around with the mouse. On a phone, use the left pad and drag on the right.

Approach a colored dot on the radar. With live dialogue enabled, each local can strike up a conversation the first time you linger nearby. They can notice a sprint, a jump or a late-night visit. Press **Tab** or tap **Talk** to speak in English. Press again to cancel. Press **Enter** or tap **Type** to write instead. You can speak first or interrupt a reply. Walking away or opening the menu ends the turn.

| Local | Look near | Try asking |
|---|---|---|
| Tara | Main gate | Where can I meet the electronics expert? |
| Krishna | White door of the Automation and Incubation Center | How would I wire a light sensor? |
| Rohan | Basketball court | What would Virat Kohli do with a basketball? |
| Maya | Canteen | What tea goes with a rainy day? |
| Nisha | Library | How do you cope with exams? |
| Bikash | Bike parking | Where did you last see your bicycle? |
| Gopal | A Block workshop | Can you fix an alarm clock that hates mornings? |

For local conversations, add `CEREBRAS_API_KEY` and `SARVAM_API_KEY` to the ignored root `.env` using [the template](.env.example). Run `npm run start:voice` after the arena build. Both keys stay on the server. The ordinary local server supports exploration without AI. Use the dedicated voice service for [hosted conversations](deploy/aws/README.md).

Cerebras generates openings and replies live. Both use the shared quota. With sound on, Sarvam AI streams each character's voice as the audio becomes available. If Sarvam is unconfigured, fails to start or takes over two seconds to deliver audio after the caption, Amazon Polly reads the same line. For local fallback, use an AWS profile with `polly:SynthesizeSpeech` in Mumbai. Set `AWS_PROFILE` in `.env` if needed. If both services fail, the caption stays visible. Muting before a turn skips both speech services. The browser may use its own speech recognition service when you choose to speak. Avoid including private information.

Press **V** or tap **3P** to switch cameras. Free roam always starts in third person and keeps your match camera setting separate. **Esc** or the menu button pauses exploration. Choose **Leave free roam** to return to the same screen, including any pending room invitation.

Use the fullscreen icon beside the sound control on the home screen or in a lobby. The in-game menu also has a fullscreen toggle. Browser support varies. A desktop fullscreen choice lasts until you exit fullscreen. On phones, the game also requests fullscreen automatically when you enter. If a browser declines, you can still play in landscape.

### Match rules

A round can open anywhere from the main gate to the court or the streets between buildings. The map stays open, and the objectives and supply cases move to the new area on rematch. The first player or team to reach the goal wins. Otherwise the higher score after three minutes wins, with a draw on equal scores. Team modes split players between Lime and Ember and disable friendly fire.

| Mode | Goal | How to score |
| --- | ---: | --- |
| Free-for-all | 5 | Tag any rival |
| Team clash | 12 | Tag opponents |
| Three posts | 60 | Stand in the rings to claim them. Owned posts score every two seconds |
| Moving zone | 50 | Hold the active ring. It moves every 25 seconds |
| Badge rush | 10 | Collect opposing badges. Recover friendly badges to deny points |
| Flag run | 3 | Bring the enemy flag back while your flag is home |

Each player starts with 100 shield. Weapon, range and hit location affect damage. The number next to the crosshair shows confirmed damage. Quick hits on the same opponent add up, and amber marks a critical hit. A tag sends you to a new location after three seconds. The game looks for a clear exit near the fight and checks cover, enemy movement, recent deaths, pickups and predicted grenade blasts. Your two seconds of protection end early when you fire, throw a grenade or take the other team's flag.

- Starts and respawns favor positions behind cover, with space to move before meeting a rival. Look for names above visible players. Solid cover hides the name as well as the player.
- Each life starts with one grenade. The fuse lasts 2.2 seconds, including bounces. Walls shield players from the blast. Your own grenade can hurt you.
- Walk over a teal case to recover up to 40 shield or an amber case to fill all six magazines. Cases are shared. A used case reappears in 22 seconds.
- In team modes, mark a location under your reticle. Only your team sees the ping, and it disappears after six seconds. Use the compass to call out a bearing.

If a connection drops, return in the same tab. The server holds your seat for 20 seconds after detecting the disconnect. Other players keep playing while both sides still have opponents. Leaving intentionally releases the seat.

### Controls

| Action | Keyboard and mouse | Touchscreen |
| --- | --- | --- |
| Move and sprint | WASD, hold Shift while moving forward | Left pad, push to the edge to sprint |
| Look | Click the game, then move the mouse | Drag on the right |
| Fire | Hold left click or F | Hold Fire and drag to follow a target |
| Aim down sights | Hold right click | Tap Aim to toggle or slide from Aim onto Fire |
| Jump | Space | Up arrow |
| Crouch or slide | Hold C, start during a sprint to slide | Tap the down arrow |
| Change weapon | 1–6, wheel or Q | Tap the double arrows to cycle, hold to pick |
| Reload | R | Tap ammo |
| Throw grenade | T | Tap the grenade |
| Team ping | Z or middle click | Tap the radar |
| First or third person | V | Tap 1P or 3P |
| Scores and performance | Hold Tab | Tap the timer, then tap the board to dismiss |
| Sound and aim sensitivity | M for mute, Esc for menu | Open the match menu |
| Bounced light (3D) | G | Toggle in the match menu |
| Leave | Esc, then Leave room | Menu, then Leave room |

The six slots hold the Kestrel carbine, Swift SMG, Breaker pump shotgun, Lynx marksman rifle, Finch pistol and Bison light machine gun. Magazines retain their own ammo when switching. Empty weapons reload automatically. Use headphones to tell which direction shots, footsteps, reloads and grenade bounces come from. Crouching quiets footsteps.

**Two-thumb play.** Keep your left thumb on the pad. Hold **Aim** with your right thumb, slide it onto **Fire**, then drag to follow your target. Lifting your right thumb stops firing and returns to your previous sight setting. You can also drag straight from **Fire** to shoot without raising the sights.

For the longest sight, select **4** for the Lynx and hold the right mouse button or tap Aim. The 6× view is confined to the glass. Watch the ground outside the scope for movement. Kestrel has 1.5×, Swift 1.25× and Bison 2×. All four bring you up to the eyepiece from either camera, then return to your chosen view when you stop aiming. Breaker and Finch have iron sights.

Phones require landscape. The game requests fullscreen and orientation lock on entry. Where a browser or device denies those requests, rotate manually to use the full available browser area. Keep **Graphics** set to **Auto** for adaptive resolution and automatic Lite fallback. **3D** uses WebGL 2, **Native** targets the display resolution within GPU limits, and **Lite** uses a reduced campus mesh with software depth testing. A simpler canvas fallback supports browsers without WebAssembly. Collision heights and hit regions approximate the visible geometry.

## Local play

Run `npm start` in a built checkout and open [the local menu](http://127.0.0.1:3001/). For devices on a trusted network, run `npm run lan` and use the printed LAN address. This listens on all IPv4 interfaces. Use `npm start -- 3100` for a different local port. Rooms are separate on each server.

| Route | What opens |
|---|---|
| `/` | Online rooms for 2–8, Campus Hunt, Practice, Free roam, controls and credits |
| `/walk/?at=1` | The original standalone walk, available by direct link |
| `/passport/` | The original stamp challenge, available by direct link |
| `/THIRD_PARTY_NOTICES.txt` | Attribution and full upstream MIT license |

The original walk and stamp challenge keep their own controls. On those two pages, walk with WASD or the arrow keys, drag to look, hold Shift to run and press M for the map. Both pages offer a map if WebGL 2 is unavailable.

## Build on a fresh machine

Use Python 3.11 and Node.js 22.13 or newer. On Debian or Ubuntu install `fonts-liberation`, `fonts-noto-core` and `libfribidi0` for the signs. Install a C++17 compiler such as g++ or clang++ to bake the daylight volume. Without one the build can use uniform ambient light. Local play needs no accounts or API keys.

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
- `npm run build:arena` regenerates the menu, multiplayer client, collision data, navigation grid, starting areas and binary mesh from the existing model.
- `npm run build -- walk game` refreshes both existing modes after a UI or rendering change.
- `npm test` checks the tracked files, server, generated menu, attribution, walking rules, duel simulation, WebSockets and the hosted room protocol. Run `npm run test:game` and `npm run test:walk` for additional browser suites on a machine with a GPU.
- `npm run test:arena:browser` checks desktop, touch, invite links, reconnects, eight browser guests and the sound bank. Use a local Chromium executable. Set `CHROMIUM` to its path if needed.
- `npm run test:arena:webgl` draws the full 3D scene with Chromium's software WebGL backend. It checks first-person hands, the shoulder camera and indirect light. It also compares the Lynx glass to a separate 6× reference render and checks that the surroundings stay at 1×.
- `npm run bench:arena` simulates eight clients at several latency and jitter levels. The output measures the simulation and transport, independently of graphics performance.
- `npm run bench:mobile` plays Campus Hunt with two simulated thumbs at 800×360 in Chromium. It reports frame intervals, time in the draw callback and stick layout reads in Lite at normal speed and with 4× CPU slowdown. Pass `-- --auto` to test Auto on the available GPU. Set `CHROMIUM` as above. Compare runs on the same machine with other heavy applications closed. A throttled desktop browser cannot predict a particular phone's frame rate.
- [Local multiplayer stress tests](tools/stress/README.md) measure live rooms against an isolated Worker with local D1 or the Node WebSocket server. The runner starts its own loopback server and accepts no external targets.
- `npm run art:arena` uses Chromium to bake Lite weapon and character sprites after a model change. Rebuild the arena to serve the new sprites.
- `npm run art:roam` regenerates the unarmed Free roam character sheet for Lite graphics.
- `npm run art:locals` regenerates the civilian character sheet. Edit the personalities, [Bulbul v4 Flash speaker IDs](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/voices) and Polly backup voices in `server/characters.js`.
- `npm run art:loadout` renders the starting-weapon images with Blender from the same weapon meshes.
- `npm run build:site` packages an existing full build with the Worker and D1 schema. See [publishing](docs/PUBLISHING.md).
- `npm run start:passport -- 3100` runs the original standalone Passport server.

The Linux build can produce a different model key from the precomputed visibility data. The renderer falls back to drawing more geometry. See [architecture](docs/ARCHITECTURE.md) and [modelling](docs/MODELLING.md) for details.

## Source and rights

The first local commit preserves all 113 tracked files from upstream revision `70779fbee211943a2059b027eb21acd8c05b8f1a`. The [current deployment](deploy/aws/README.md) uses Vercel and AWS. The upstream checkout and its remote are separate. The repository includes the original buildings, campus layout, emblems, wall paintings and photo-derived artwork. The [menu illustration](docs/BATTLE-ART.md) uses an in-game view of the campus gate as its reference.

The project owner confirmed permission for the public full-map browser release. See [permissions](docs/PERMISSIONS.md) for future uses. The original [MIT license](LICENSE), [rights exclusions](NOTICE.md) and [attribution](THIRD_PARTY_NOTICES.txt) are retained. This project is unofficial.

The [archived upstream README](docs/upstream/README.md) and related upstream documents describe the original project. Use [this project's release checklist](docs/PUBLISHING.md) for Campus Arena.
