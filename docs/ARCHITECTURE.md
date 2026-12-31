# How it works

`python build.py` runs five stages. The arena and both original single-player modes share the campus geometry. The [launcher artwork](BATTLE-ART.md) uses the campus entrance as a reference.

```mermaid
flowchart LR
  A[src/campus<br>model] -->|build/model| B[src/walk/world.py<br>walls and places]
  B -->|build/walk/world.json| C[src/walk/build.py<br>offline walk]
  B -->|build/walk/world.json| D[src/game/build.py<br>public game]
  A -->|build/model| C
  A -->|build/model| D
  E[assets] --> C
  E --> D
  D --> F[dist/campus-passport]
  A -->|build/model| G[src/arena/build.py] --> H[dist/arena]
```

| Stage | Command | Result |
|---|---|---|
| Model | `python build.py model` | `build/model/display.npz` with points, triangles and colours |
| World | `python build.py world` | `build/walk/world.json` with solid shapes, steps, places and doors |
| Walk | `python build.py walk` | `build/walk/index.html`, one offline page for checking the model |
| Game | `python build.py game` | `dist/campus-passport`, the public game |
| Arena | `python build.py arena` | `dist/arena` with the multiplayer game, menu, map, audio and notices |
| Export | `python build.py glb` | `build/model/campus.glb` for Blender and other 3D programs. Not part of the normal build |

## The model: `src/campus`

- `build.py` places every building and calls the modules that draw it.
- `core/primitives.py` has the drawing calls, such as `box`, `disk`, `line`, `surface` and `block`. They add shapes to one shared list.
- `core/settle.py` moves overlapping surfaces apart by a hair, so they don't flicker.
- `core/lettering.py` turns sign text into flat shapes.
- `buildings`, `grounds` and `art` hold one module per place.

Positions are in **plan units**: `x` runs right on the campus plan, `z` runs down, and `y` is up. One unit is about 0.16 m, which nobody has measured on site. In the saved files, a position is `([x, y, z] - [759, 0, 512]) / 665`.

## Walking: `src/walk`

- `world.py` draws the model again and records the calls. Anything tall enough becomes a solid shape. It then proves that each listed place can be reached on foot.
- `core.js` moves the walker, slides along walls, climbs steps and stops at doors. It has no browser code, so Node can test it.
- `look.js` draws the realistic picture: light, shadows, sky and surface patterns.
- `materials.py` picks a surface for each point from its group and colour. Group names matter here.
- `walk.html` is the page itself.

## The game: `src/game`

`build.py` takes the offline walk and changes it into the game. It replaces exact pieces of `walk.html` and `look.js`, and stops with a message if a piece is no longer there. When that happens after your edit, update the matching `swap` or `cut` line.

- `game.js` has the ten stops, stamps, questions and timer.
- `load.js` fetches the model while the title screen shows.
- `view.js` and `draw.js` skip whatever can't be seen.
- `pace.js` lowers the resolution for a moment when the graphics chip falls behind.
- `return.js` brings the visitor back to the same spot when a phone stops the page's graphics.
- `screen.js` handles the picture buffers.

The build also refuses to publish certain words, such as restroom labels and maintenance notes.

### Visibility lists

Buildings hide most of the campus. `assets/visibility` lists what can be seen from each square of ground, so the game draws only that. The lists fit one exact model. If the model changes, the build says so and the game draws everything: it looks right, but runs slower. The [upstream documentation](upstream/README.md) describes the original pipeline.

Signs are traced from the fonts on your computer, so a build on another system can differ slightly from the published one. That also counts as a changed model.

## Multiplayer arena

The arena reads the same plan coordinates and walking data as Passport. No extra campus model or networked game engine is required. The browser builds a camera and controls around a shared deterministic simulation.

- `server/duel.js` applies six weapon profiles, player contacts, respawns and scores. `src/arena/rules.js` handles objectives, teams and win conditions. `practice.js` drives the same simulation locally with up to seven bots.
- `tools/bake-spawns.js` builds a compact walkable grid and validates the headroom, ground and exits around candidate sites. The grid excludes sealed courtyards and ledges. A room and round seed select a formation with opponents behind cover. The current campus has 10,807 eligible return sites and 727 formations. Badge rush and Team clash share formations.
- Campus Hunt runs on-device using a dedicated single-life variant of the team simulation. The solo player and seven bots start at widely separated points on the connected campus. Bots patrol separate routes, investigate sounds and search around their last sighting. Reacquiring a clear view takes time. Eliminated bots stay out, and victory requires a living player when the last bot falls.
- `lighting.js` synchronizes the two lighting pickers on one device. The renderer changes the sky, light and haze independently of the shared simulation. The Lite renderer retains baked terrain shading.
- `spawns.js` samples a different set of reachable points on every life. The search uses walking distance to combat or a relevant objective. It checks spacing, projected enemy motion, sight lines, recent deaths and placements, pickups, objectives, and both current and predicted grenade positions. The first player in a simultaneous wave reserves a position before the next player returns. After all placements, players face the nearest rival or a clear way around cover.
- `navigation.js` also guides the Practice bots. Practice shares its decoded map and collision data with the renderer. It discards pending controls on death and interpolates opponents across one simulation tick for high refresh displays. Online movement and trigger commands carry a life number to reject late input on a new life. The room stores the active area, pad IDs and placement history in its checkpoint. Older saves retain the legacy pad numbering and central objectives.
- Grenades share the bullet sweep and the 60 Hz clock. A radius of 0.55 plan units catches narrow obstacles. The solver reflects only the normal velocity, damps tangential motion, and advances the remaining fraction of the step. At tick 132 a blast samples line of sight at three body heights. Damage falls off with distance. Supply claims check the closest eligible grounded player and save a 22-second cooldown for that site.
- The shoulder and Free roam cameras check both the eye and the upper torso. `mesh.camera_grid` slices the display mesh at sixteen heights to catch overhangs and trunks left out of walkable solids. The Worker and client use the same camera limit when converging on the reticle. Camera-only details leave shot, player and grenade collisions unchanged.
- `movement.js` runs at 60 fixed steps per second. It uses the model's approximate scale of 0.16 metres per unit and 9.81 m/s² gravity. Ground traction limits acceleration. Sliding retains momentum and applies friction. When two players make contact, each push rechecks the floor under the new position. A small step keeps both feet grounded. A shove over a ledge starts a fall. Swept projectile segments test walls and head and body volumes along the flight path. A third-person line of sight is checked from the shooter too. The collision model uses simplified cover shapes.
- `server/rooms.js` validates commands, holds seats during a short interruption and assigns each round a fresh number. The browser sends controls and trigger edges. The server owns the clock, positions, ammo, damage and score. The Node and hosted transports are described in [publishing](PUBLISHING.md).
- `predict.js` immediately simulates local controls, discards acknowledged inputs and replays the remainder on authoritative positions. It smooths small corrections against collision geometry. A separate playback clock blends recent opponent poses using velocity and measured arrival jitter. For a moving target, the server can consult up to 21 ticks (350 ms) of previous poses. Respawn and immunity boundaries limit the rewind.
- `wire.js` compacts poses and discrete events for each receiver. `server/checkpoint.js` separately packs exact server state, including the current fuse on active grenades. The second journal format records short movements in 1/64-unit steps and falls back to a complete pose on large changes, respawn or a change in stance. The Worker chooses the motion record format from the existing row as it appends each command. The room filters six-second position marks by the receiving player's team before transmitting them. There is no live enemy tracking in a ping.
- `play.js` binds mouse, keyboard, touch and the fixed-size HUD to the simulation. `display.js` keeps the header and game menu in sync with browser fullscreen, gates phone play on landscape and requests orientation lock during a user gesture. Browsers can decline either API. Each thumb has its own pointer ID. The stick caches its bounds until release or resize and updates its visual position once per frame. Aim raises the sights on contact. Releasing over Aim toggles the lock. Sliding onto Fire instead starts a shot with the original bearing and tracks from the point of entry. A dedicated look finger takes priority while held. A quick trigger press retains its aim and weapon until the next simulation tick.
- On touchscreens Auto starts WebGL at up to 921,600 pixels and checks average frame time every half second. It waits for sustained headroom before restoring detail. Under sustained pressure the Lite renderer also reduces its internal resolution and the range of the smallest scenery details. The HUD and touch coordinates stay in CSS pixels throughout.
- `roam.js` drives a local walker using the shared 60 Hz movement integrator. The menu pauses exploration. `locals.js` walks seven campus residents around short loops, stops the nearest one in speaking range and checks sightlines from the visitor's eyes. WebGL renders civilian meshes and Lite loads `locals.webp` alongside `roam.webp`. No multiplayer seat is allocated.
- With live voice enabled, `conversation.js` waits 1.2 seconds near a local before requesting an opening over the dedicated `arena-roam-v1` WebSocket. A greeting carries only the NPC ID, audio preference and two validated game cues for lighting and movement. Talking first cancels the timer. Each Tab or Talk action starts one browser speech recognition turn. Enter or Type bypasses the microphone. The gateway keeps up to two preceding exchanges per local in memory for that socket, including the opening as assistant speech, and cancels work on disconnect. Only counts and timestamps persist in SQLite.
- `server/converse.js` makes one bounded Cerebras Inkling 2 Small call per opening or response. A failed opening stays silent. A failed player turn shows a status message. At most two of three simultaneous calls can be automatic openings. A single host admits at most 12 requests per rolling minute and 300 per rolling 24 hours, including cancelled requests. Each request permits at most 1,750 serialized UTF-8 bytes plus 160 completion tokens. Budgeting 2,200 tokens per call including framing yields conservative ceilings of 26,400 per minute and 660,000 per day even if every token is uncached. Other consumers of the same Cerebras account can use the same limits.
- For unmuted players, `server/sarvam.js` connects to [Bulbul v4 Flash](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/streaming-api/web-socket) while Inkling writes the line. The game sends the validated caption to the browser, then sends only that line to Sarvam. A speech failure leaves the caption available. Each 24 kHz mono PCM chunk gets a WAV header in memory and travels immediately over the game’s voice socket. `sound.js` schedules adjacent clips on the Web Audio clock. Interrupting the reply stops queued audio and closes any unfinished stream. The game saves no speech files.
- If Sarvam is unconfigured, fails before any audio or misses the two-second first audio deadline after the caption, the server sends the same line once to Amazon Polly in Mumbai. Polly returns one neural MP3 using the character's backup voice. A cancellation or a partial Sarvam stream suppresses this fallback. Both services share a single dialogue turn and neither needs the player's transcript. If Polly also fails the caption remains available.

### Lighting and materials

The design draws on [Building Afterlight with Astra](https://developers.openai.com/blog/building-afterlight-with-astra). The campus has a fixed sun, so most diffuse illumination can be computed before a player loads the map.

1. `daylight.py` passes a filtered copy of the real campus triangles and linear colours to `daylight.cpp`. The C++ baker builds a bounding volume hierarchy, then traces 48 directions from each of 732,160 sample positions. A shadow ray at the first hit determines how much light that surface can reflect from the sun.
2. A volume stores indirect RGB and sky visibility separately. Horizontal filtering reduces noise near walls. The build caches the result by geometry and baker settings. With no working C++17 compiler the renderer falls back to uniform ambient lighting.
3. `renderer.js` samples the volume in WebGL 2. A separate sun pass and a local moving shadow map let players cast shadows while the baked light stays fixed. Materials vary in roughness, window reflection and surface detail. Foliage instances follow the original planting. `models.js` builds posed human characters and weapon meshes.
4. The two strongest nearby flashes from other players or grenade blasts briefly light facing surfaces. Samples from an overhead height texture estimate whether a wall blocks that light. The simulation uses the collision geometry independently to decide damage.
5. In a 3D match, stand in shade and press **G** twice, or use **Bounced light** in the menu. Only the indirect surface colour changes. The sky term and direct sunlight stay fixed. The effect is a precomputed estimate of one diffuse bounce.

Adaptive scaling keeps the canvas at the same CSS size. The Lite path renders a reduced mesh using a software depth buffer in WebAssembly and sprites generated from the same character and weapon models. Canvas provides a further fallback. These paths trade detail for compatibility.

### Motion and firing

Travel distance drives the stride cycle and footstep sounds. Direction, stance and speed shape the stride and body lean. In WebGL each planted boot samples its own floor height. The renderer reuses the solved pose for the body, shadow, carried gear and magnified pass. Lite uses direction and phase frames rendered from the same models. Small changes in floor height ease into the camera while the collision body follows the floor.

The local trigger starts recoil, sound and the muzzle effect immediately. Angular recovery uses the same fixed clock as aim input and the rendered kick interpolates between ticks. Aiming and crouching reduce the angular impulse. Only confirmed shield loss updates the damage readout. Recent hits on the same target accumulate for 335 ms. Replaying a snapshot cannot add the damage again.

### Magnified sights

The four optical sights have rear openings defined in model coordinates. `ArenaPose.optic` projects the opening into the viewport while the weapon rises. Recoil pivots around the eyepiece. Shoulder aim moves to the eye along the same collision-tested path on the client and server. Shots and team pings use the resulting sight line.

WebGL draws the normal scene and weapon once, then renders a narrower view into a square framebuffer sized for the opening. Both passes reuse camera orientation, lighting, shadow maps and character poses. The second pass omits the local weapon. The glass shader samples that view within the rear opening, with a small amount of distortion near the rim. The reticle remains on the shot axis. Markers project against both views and hide where the housing blocks them.

Lite renders the magnified scene in a second canvas for long sights and at full quality. During a raise or on slow devices it can sample the current frame before the weapon is drawn. This reduces detail but preserves the level of magnification and the direction of aim.

### Sound and effects

The original Sound effects are packed into the game audio bank by `tools/pack-audio.py`. Playback uses Web Audio with distance, direction, obstruction, surface-dependent footsteps and short reflections estimated from nearby geometry. `effects.js` handles cosmetic tracers, bouncing casings and debris. It builds supply cases, beveled badges and both sides of each waving team flag from the same solid panels for WebGL and Lite. A carried flag follows the interpolated shoulder pose. First-person play and a close third-person camera hide the local flag to keep the sight clear. Near a stationary flag, the stand and radar marker remain visible as the camera passes through the cloth. `ordnance.js` shares a tumbling grenade, blast and debris geometry across the GPU and software renderers. Only server events confirm hits in online play.

The current bank has 42 cues. Weapon profiles select separate shots, swaps and reload sequences. A local switch cancels scheduled reload audio. Player travel drives the footstep rhythm. Jump, slide, landing, nearby grenade impacts, and teammate pings each have their own cues. The mixer reserves foreground voices when several players fire at once.
