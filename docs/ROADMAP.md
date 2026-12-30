# Campus Arena

## Implementation plan for a multiplayer browser FPS

> This document preserves the original proposal. The [playable release](../README.md) now supports rooms for two to eight friends, six competitive modes, six weapon types, local bots, first- and third-person cameras and both original solo modes. See [architecture](ARCHITECTURE.md) for the implementation and [publishing](PUBLISHING.md) for the current deployment. The estimates, menu designs and rules below are historical.

Based on [Thapathali Campus Passport](https://github.com/baduneev/thapathali-campus-passport) at `70779fb`. This is a proposed design. The scope, gameplay values and estimates below are starting points for playtesting.

**First playable milestone** — Two friends on different networks open one link. They see each other move through a recognizable section of the campus, tag each other with a pulse blaster, see the same score, respawn and play again. Neither player installs software, creates an account or sets up port forwarding.

**Release goal** — Any visitor can create a private room for 2–8 players. The original Passport walk remains available. The new game has its own entry point, visuals, sounds, code for matches and deployment.

## 1. What friends will experience

| Screen | What the player does | What the game handles |
|---|---|---|
| Home | Choose a nickname or accept a generated one. Select Create room or Join by code. | Check WebGL 2, explain unsupported devices, show connection quality and preload the map. |
| Lobby | Send a link, QR code or eight-character code. Pick a color and mark ready. | Show who is loading, ready or disconnected. Show the current host, available seats and region. |
| Warm-up | Move and test the blaster while waiting for a friend. | Disable scoring. Explain controls with prompts that disappear after first use. |
| Match | Click or tap to enter. Move, aim, fire and reload. | Count down from three, show time, shield, ammunition, score, feedback on hits and a compact event feed. |
| Results | Compare scores, vote for a rematch or leave. | Keep the same link and roster, reset round state and let the host start the next round. |

**Suggested first ruleset**

- Free-for-all, including 1v1. A round lasts five minutes or until one player earns 15 tags. Highest score wins at time. Equal leaders share the win. A tag is worth one point.
- Everyone starts with the same pulse blaster and 100 shield. Start with 25 damage per hit, five shots per second, 20 charges and a 1.5-second reload. This gives four hits per tag. Tune from playtests.
- Respawn after three seconds. Show a two-second protection effect that ends immediately on firing. Use a brief recap in place of a free camera. Prevent players from scouting through walls while waiting.
- Start once at least two players are ready. Anyone still loading or joining mid-round waits for the next round. If only one connected participant remains, pause for up to 20 seconds, then return to the lobby without declaring a winner.
- Desktop controls use WASD, pointer-locked mouse aim, left click to fire, R to reload, Shift to run, Tab for scores and Esc to release the cursor. On touch use a left movement pad, right look area, separate fire and reload buttons, and an optional sprint threshold. Allow sensitivity, handedness, sound and motion settings.

**Original identity** — Treat the campus as an after-hours sci-fi sport. Use distinctive robot avatars, luminous shield rings and an animated stamp when a player scores. Give players shape and pattern cues as well as color. After the core loop works, try a rotating stamp challenge where controlling a glowing kiosk earns team points. Keep the first version to one ruleset.

## 2. Adapt the existing project

| Existing component | Proposed change | Why it matters |
|---|---|---|
| `src/campus/`, `build/model/display.npz` | Reuse the campus geometry pipeline. Add an arena variant with original signs, abstract artwork, game boundaries and props. | Preserve the recognizable architecture and avoid rebuilding the whole environment. |
| `src/walk/world.py`, `build/walk/world.json` | Export the selected play area, floors, movement shapes, spawn candidates and additional 3D blockers. | The current walker knows where a player can stand. Shots need height information too. |
| `src/walk/core.js` | Share `makeWalker(world)` between Node and browser. Extract the acceleration and speed logic currently injected by `src/game/build.py` into a fixed-step movement function. | Both sides must compute the same position for the same sequence of inputs. |
| `src/game/build.py`, `src/walk/walk.html`, `src/walk/look.js` | Extract shared geometry packing, shader setup and rendering functions incrementally. Add an independent arena entry point. | The existing build replaces exact strings in the walk template. Adding another series of replacements would make both modes fragile. |
| `src/game/load.js`, `view.js`, `screen.js`, `pace.js`, `draw.js` | Reuse loading, view culling and resolution scaling. Add dynamic actors, first-person blaster, effects and HUD passes. Render every animation frame during play, including while standing still. | Other players continue moving even when the local player is idle. |
| `src/game/return.js`, tour navigation and local saves | Keep these behaviors in Passport. Arena restores a session from server state. Remove tour teleport, overview, benchmark shortcuts and local position recovery from competitive play. | A refresh cannot move a player, refill shields or manufacture points. |
| `tools/serve.js`, `src/game/vercel.json` | Preserve the static Passport server. Add a long-running Node server and an arena-specific content security policy. | The existing static deployment alone cannot run live matches. |

### Map design and build contracts

1. **Start compact.** Use a connected outdoor section with the campus's recognizable brickwork, courtyards and sports surfaces. Create two interlocking loops around an original central stamp pavilion. Use bright, visible barriers and distinctive props for orientation. Test how quickly two people meet. Aim for a median of 5–12 seconds from respawn to encountering another player in a duel. Widen the arena for larger rooms only if measurements justify it.
2. **Keep the first movement model grounded.** Retain stairs, ramps, running and wall sliding. Defer jumping, climbing, interiors and moving platforms until the simulation supports vertical movement. Give everyone the same fixed daylight setting and gameplay geometry at all graphics presets.
3. **Build three outputs from one map definition.** Generate render assets, shared movement data and a server collision model with explicit height ranges for solid objects. Mark purely decorative surfaces separately. Use plan units consistently, with one tested conversion between normalized mesh coordinates and simulation space. Share a map version across all outputs.
4. **Validate boundaries and spawns.** Run the existing reachability approach from every spawn. Check that spawns are inside bounds and have clearance. Pick a valid spawn away from recent activity, penalize immediate visibility to opponents and repeated use, and use the least exposed valid option if the arena is busy. Never trust a spawn supplied by a client.
5. **Make the map publishable.** Retain the MIT copyright and license. Review [NOTICE.md](https://github.com/baduneev/thapathali-campus-passport/blob/70779fb/NOTICE.md) for excluded names, emblems, paintings, statues and pictures. Replace or obtain permission for these before releasing the separate game. Inspect both the rendered scene and shipped texture files. Use fictional team identities and clearly identify the project as unofficial.
6. **Rebuild visibility data.** The current Linux build produced model key `8e5a8ec0d48a`, while the repository has data for `68b5fbf78e12`. Adapt `tools/survey.js` and `tools/seen_check.js` to target the arena build, generate lists for the final geometry, check sampled views against full rendering and keep a full-render fallback. These files only optimize drawing.

## 3. Multiplayer architecture

```mermaid
flowchart TB
  A[Friend A · WebGL 2] <-->|HTTPS and WSS| E[Public domain · TLS proxy]
  B[Friend B · WebGL 2] <-->|HTTPS and WSS| E
  E -->|Page and assets| C[Static arena build]
  E <-->|/ws| D[Node.js · ws]
  D --> R[Room registry and sessions]
  R --> M[Isolated match simulation per room]
  P[Python arena build] --> C
  P --> W[Versioned movement and 3D collision data]
  W --> M
  W -->|Movement subset| C
```

Start with Node.js 22 or newer, the `ws` package on the server and the built-in browser WebSocket API. Run one persistent process with isolated in-memory rooms. The room creator controls lobby options. The server owns the simulation, so a host can leave without ending the game. No database is required for temporary matches.

### Room lifecycle

- Generate a random invite token for the share URL and a separate short, unambiguous room code. Example link format `https://<game-domain>/arena/#join=<invite>`. Read the fragment in the app, then send it over the secure socket. A room code grants lobby access only. Use separate private credentials for host actions and reconnects.
- Use states **lobby → countdown → playing → results → lobby**. Give each round a unique ID. Require the same protocol and map versions before marking a client ready. Cancel countdown if readiness drops below two. Show useful errors for full, locked, expired or incompatible rooms.
- Stop movement and firing on disconnect. Keep the avatar vulnerable during the grace period in an active match. Reserve the seat for 20 seconds and restore the current state using a short-lived, rotating reconnect token. Reject duplicate active sessions. Transfer host privileges to the longest-connected eligible player if the host leaves.
- Let hosts lock the room, remove participants and rotate the invite. Retire empty rooms after five minutes. Omit public room discovery, free text and voice from the first release. A guessed code must face rate limits and a locked room must refuse new visitors.

### What travels over the network

| Direction | Messages | Essential fields |
|---|---|---|
| Browser → server | Create, join, ready, start, rematch, resume | Version, nickname, invite or resume token where applicable, requested lobby action |
| Browser → server | Input | Round ID, monotonic sequence, movement axes, view angles, sprint, trigger and reload. No absolute position, hit target or score. |
| Server → browser | Welcome and room updates | Player ID, private resume token on welcome, roster, host, state, map version and round settings |
| Server → browser | Snapshot | Server tick, last processed input for this client, round deadline, player positions, facing, velocity, shield, ammunition, reload, respawn state and score |
| Server → browser | Events and errors | Unique event ID, round ID, confirmed hit, tag, respawn, round end or actionable rejection reason |

### Simulation, aiming and fairness

1. Start with **30 simulation ticks and 15 full snapshots per second**. Render at the device’s frame rate. Use a monotonic clock and bounded catch-up. A burst of commands must never grant additional travel or extra fire time.
2. Validate message size, schema, finite numbers, sequence, round, role and rate. Normalize movement axes. Clear held actions when the page loses focus and neutralize stale input after roughly 250 ms. Drop obsolete unsent snapshots for slow clients and close persistently overloaded connections.
3. Apply movement, resolve actions and publish results in a documented order. Enforce shield, ammunition, cooldown, reload, protection and respawn times on the server. Process same-tick actions against one consistent pre-damage state and define simultaneous tags as trades. Award a point only once per tag.
4. For each accepted shot, use the server eye position and validated aim. Compare the nearest intersection with a player capsule against the nearest solid map intersection. A nearer blocker stops the shot. Index the simplified geometry once at startup. The current `walker.hidden()` checks building footprints for labels and cannot decide hits.
5. Predict local movement immediately and replay unacknowledged inputs after each correction. Smooth small differences and snap on respawn. Interpolate other players about 100 ms behind the server timeline. Play local trigger feedback immediately. Confirm hits and points only after the server responds.
6. Measure before adding lag compensation. If playtests show consistent misses under latency, retain a short history of player poses and evaluate shots against server-estimated view time, capped initially at 150 ms. Never rewind across a respawn or a round reset. Recheck against recorded test cases.

## 4. Proposed code organization

All paths below are planned additions. Keep generated files under ignored `build/` and `dist/` directories.

| Path | Responsibility |
|---|---|
| `src/arena/build.py`, `src/arena/map.py` | Arena asset packaging, rules, boundaries, spawns, collision export, version manifest |
| `src/shared/movement.js`, `rules.js`, `protocol.js` | Fixed-step simulation helpers, constants and message validation shared across runtimes |
| `src/arena/client/` | Menu, input, camera, networking, prediction, avatars, effects, audio, HUD and accessibility |
| `server/index.js`, `rooms.js`, `match.js`, `collision.js` | HTTP and socket service, membership, authoritative tick and hit decisions |
| `tests/arena/` | Replay, collision, room lifecycle, multi-browser and load tests |
| `dist/arena/`, `build/arena/` | Public browser files and separate server-side artifacts respectively |

Add an explicit arena stage to `build.py` while leaving the default Passport build intact. Proposed developer commands are `python build.py model world arena`, `npm run dev:arena` and `npm run test:arena`. Add a lockfile for new Node dependencies and run both products in CI. Never serve the repository root or overwrite Passport assets.

## 5. Delivery sequence and estimates

Estimates assume one experienced full-time developer, straightforward original low-poly assets, one region and access to a few real devices for playtesting. These are engineering days, excluding any wait for permissions. Re-estimate after the first two-player session.

| Phase | Work | Demonstration required to finish | Days |
|---|---|---|---|
| 1 · Establish the baseline | Preserve Passport tests. Add the arena build, extract the smallest reusable rendering interface, load one bounded section and measure frame times. | Both builds load independently. An arena change leaves the tour and saved stamps intact. | 2–3 |
| 2 · Get friends into one room | Add a Node service, invite links, guest seats, a test deployment, shared movement, remote robot models and snapshot interpolation. | Two browsers on different networks join by link, see each other move, and agree on walls and stairs. A third browser in a different room sees neither. | 3–5 |
| 3 · Complete the first duel | Add the blaster, height-aware blockers, hit tests, shield, score, respawn, timer and rematch. | Two friends finish a 1v1 round, agree on the result and restart without a new link. A test shot above a low prop passes while a shot into it stops. | 4–6 |
| 4 · Make 2–8 players reliable | Add reconnects, authority transfer, lag testing, room controls, spawn tuning, socket limits and support for several simultaneous rooms. | Eight clients finish three matches. A host departure, duplicate messages and a reconnect produce no extra points or leaked seats. | 5–8 |
| 5 · Finish the player experience | Complete original art, distinct player animations, recoil, UI cues, spatial effects, touch controls, reduced motion, performance presets and visibility data. | Desktop and mobile friends can finish a match together. All gameplay cues work with sound off. Art and attribution review passes. | 4–6 |
| 6 · Release a friends beta | Set up production TLS, operational checks, load tests, privacy notice, error messages, deploy and rollback procedures. | Someone outside the development environment opens a fresh link, joins a room, completes a round, reconnects and rematches. Passport still works. | 4–6 |

**First playable duel** takes an estimated **9–14 developer-days** through phase 3. **Friends beta** takes **22–34 developer-days in total**, roughly 5–7 working weeks. If the renderer extraction runs long, keep the map smaller and the robot art simpler. Preserve server authority, collision checks and cross-network testing.

### First five engineering tasks

1. Capture a baseline build, a sample input replay and representative desktop and phone frame timings. Keep the current `npm test` checks green.
2. Add a selectable arena build and a small map manifest. Render the same scene in an independent page without the Passport UI.
3. Extract a pure `stepPlayer(state, input, world, dt)` around `makeWalker`. Compare a 10,000-tick replay in Node and a browser, including steps, wall sliding and diagonal movement.
4. Implement a room registry with create, join, leave and version rejection. Cover two simultaneous rooms with automated socket tests.
5. Draw a remote robot, connect two clients and record a run under simulated latency. This is the first design review before committing time to additional content.

## 6. Hosting and operating the game

**Recommended first deployment** — One always-on virtual server or container with a public domain. Serve browser files over HTTPS and proxy `/ws` to Node over secure WebSockets on the same origin. Use a TLS-terminating proxy that supports WebSocket upgrades and long-lived connections. Keep the existing Passport deployment separate. The current workspace preview is owner-only, so sending it to friends will not provide multiplayer access.

| Concern | Starting decision |
|---|---|
| Region | If most friends are in Nepal, test round-trip latency from their actual networks to available South Asian and nearby regions. Choose by measured latency, variation and connection reliability. |
| Budget | Planning allowance of USD 10–30 per month for a small always-on pilot server, plus any domain and bandwidth charges. Verify current provider prices and load-test before promising capacity. This is not a quote. |
| Connection security | Allow only the intended origins, set an explicit production WebSocket destination in the arena CSP, restrict message sizes and rates, escape names as text, and never log invite or session tokens. Use heartbeat timeouts and scoped host permissions. |
| Privacy and conduct | Use ephemeral guest sessions. Offer generated names, enforce nickname length, allow host removal and locking, and explain what the server receives and how long logs remain. Keep the Passport privacy claims scoped to the original game. |
| Operations | Record room count, connected players, tick duration, bandwidth, correction size, disconnect reasons and errors. Add health and readiness endpoints. Reject new rooms gracefully at the tested limit. |
| Updates | Build client and server from the same revision. Validate protocol and map version before play. Drain active rooms before planned restarts. Keep the prior release available for rollback. Unplanned process loss ends in-memory matches, so provide a clear rejoin or create-room screen. |
| Growth | Start with one process. Once measured limits are reached, route each room to one worker. Add a shared room directory only when multiple workers or regions require it. Persistent profiles and rankings can use a database later. |

## 7. Release checklist

These are proposed acceptance targets. They have not been measured for a multiplayer build.

- [ ] **Joining** — A fresh guest on a different network joins by URL and by code. Invalid, locked, full and expired rooms explain how to recover. A leaked invitation can be revoked.
- [ ] **Fair play** — Test a clear hit, a wall, a low object, different floor heights, a protected player, simultaneous tags and a reload. Forged position, score, hit, impossible movement, stale round and duplicate inputs never change authoritative results.
- [ ] **Synchronization** — Test 50, 100 and 150 ms round-trip conditions with jitter and interrupted connectivity. No persistent divergence after the network recovers. Verify that neutral input, refresh, tab suspension, lost graphics and reconnect cannot reset a player.
- [ ] **Performance** — Aim for 60 FPS on a representative desktop and 30 FPS on a midrange phone at appropriate presets. Log frame-time percentiles and memory across three rounds. Use real GPU devices for sign-off. Software-rendered cloud Chromium is suitable for functional smoke checks only.
- [ ] **Capacity** — Run at least two full eight-player rooms for 30 minutes, then increase rooms until headroom narrows. Target a 95th-percentile simulation work time under 20 ms per 33.3 ms tick across active rooms. Monitor queued socket bytes and memory after everyone leaves.
- [ ] **Usability** — Test mouse capture and release, remapped keys, mobile landscape, touchscreen multitouch, safe areas, readable scores, motion settings and non-color indicators. Confirm mobile browsers can enter on a tap without pointer lock.
- [ ] **Public access** — Test HTTPS and secure WebSockets from outside the workspace. Check a fresh invite on a phone using cellular data. Run a planned update, a failed deployment rollback and an unexpected server restart.
- [ ] **Regression** — Rebuild Passport, run `npm test`, run the original browser checks on GPU hardware, and confirm that arena storage, scripts, assets and network requests cannot overwrite the tour or its stamp progress.

## 8. After the friends beta

Prioritize requests from actual play sessions. Add team matches and the stamp objective if people want more variety. If players spend too long searching for each other, revise the arena boundaries before adding another map. If people want strangers to fill empty slots, design opt-in public matchmaking with reporting, moderation and abuse controls. Treat ranked play, accounts, cosmetics, voice chat, additional weapon classes and multiple regions as separate investments.
