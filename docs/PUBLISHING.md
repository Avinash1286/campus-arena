# Publishing Campus Arena

The [public game](https://campus-arena-lovat.vercel.app/) serves the arena, Passport and the original walk on Vercel. Multiplayer uses [AWS through CloudFront](../deploy/aws/README.md). Anyone with a room link can take an available seat before the round starts. Players choose nicknames that other guests can see. There is no public room list. The URL fragment carries the eight-character invite code. Session storage keeps the private rejoin credential in the original tab.

Protocol version 4 needs matching server and client builds with identical `world.json` files. Stage both packages, test the candidate privately, then drain the old server and verify zero rooms before the upgrade. Retain both previous packages for rollback. Players with an older tab need to refresh.

## Build and verify

1. Follow the [fresh checkout instructions](../README.md#build-on-a-fresh-machine). Run `npm ci`, `npm run build` and `npm test`. The daylight build should report a full bake or reuse a full cached volume.
2. Run `npm run test:arena:browser` and `npm run test:arena:webgl` with Chromium installed. The browser checks cover real page interactions and the software WebGL check exercises the 3D shaders. Use `npm run bench:arena` to reproduce the eight-seat delay and jitter scenarios locally.
3. Run `npm run build:site`. This packages the existing build into `dist/client`, writes the Worker to `dist/server/index.js`, and copies the schema and hosting metadata. Include the root `drizzle/` migrations with their journal, hosting manifest, built metadata, migrations, client and server in the Sites package.
4. Verify that the live D1 binding is named `DB` and has the `duel_rooms` table. Keep private files and repository history out of the public assets. Check [third-party notices](../THIRD_PARTY_NOTICES.txt) and [permissions](PERMISSIONS.md) when distribution changes.

## Sites and Worker networking

Joining, loading, voting and leaving use same-origin POST requests to `/api/duel`. Hosts supporting WebSocket upgrades also offer `/api/duel/stream` to carry active play, including grenade throws and team pings. When a stream is unavailable or interrupted, inputs fall back to HTTP using the same credential and sequence numbers. The browser reopens the stream on the same seat. Retry delays increase after repeated failures and vary by seat so eight players rarely retry at once. The client rejects stale revisions and limits outstanding requests. On a responsive stream the target interval is 34 ms with up to three active players, 40 ms with four or five, and 42, 49 or 56 ms with six, seven or eight. Round-trip time and jitter can increase these intervals.

A jump, trigger press or reload can use a fourth slot while three movement requests are outstanding. If all available slots are busy and the server has sent no new revision for 430 ms, the browser may send one current input over HTTP to carry a still-live, unacknowledged action. It waits for a new revision before allowing another such request. On stream failure it drops superseded movement retries when the newer input already carries the pulse history. Throws and pings have separate retry checks.

The Worker serializes requests in one room row using an atomic SQLite append. A checkpoint stores the exact simulation state, including pending inputs, moving projectiles and recent poses. Concurrent requests replay the ordered suffix. A background write can replace the completed prefix without overwriting newer entries. The Worker attempts a checkpoint for each ten requests or 100 ms, whichever budget advances farther. Only the first crossing of a given interval triggers a write. New rooms store motion as tuples and record small pose changes as exact integer differences. Each room keeps its initial format while it is in use. This lets a stream opened before a release keep working through a deployment. A warm Worker can reuse a simulation only when the journal proves it has the same prefix. A cold Worker can reconstruct the room from D1 alone.

Server time advances the simulation at 60 steps per second. The browser predicts movement and weapon actions, then corrects against the server. New commands carry unacknowledged actions and the last received effect ID. A trigger can be repeated safely within the 42-step acceptance window. Throws are limited to one per player life. Pings carry the simulation tick so a stalled stream cannot refresh a mark via an HTTP retry. The server checks a shot against up to 350 ms of pose history and sweeps each projectile through cover and its targets. Transport delays, lost connectivity and database load still affect what players see.

After 6.5 seconds of silence, a hosted seat is considered disconnected. A disconnected player has 20 seconds to reconnect. Explicitly leaving releases the seat immediately. The last leave deletes the room. Idle rows expire after 30 minutes and are cleaned up on room creation.

## Gameplay checks

- Play Campus Hunt with all seven bots. Wait in place for an attack, then retry and confirm all seven return. Leave and start regular Practice. Confirm the bot selector and original game mode return.
- Check all five lighting options from the launcher and in a match. Test the weapon previews with sound on and muted. Verify that player labels disappear behind cover.

- Run `node --test tests/spawns.test.js tests/bots.test.js` against a rebuilt map. Keep the same `world.json` in the Worker and the browser. Every opening and all subsequent zone and flag coordinates must use the same area index. Confirm Practice can open away from the court and try rematches with one and seven bots.
- Run `npm run bench:arena` to check eight clients under injected latency and jitter. Compare sent trigger taps with accepted shots. The benchmark excludes graphics and the public network.
- Check a burst, a shotgun hit, aiming and a reload in both cameras. Test the sights, returning from behind cover and moving down steps. Confirm fresh controls work after respawn and a delayed shot from the preceding life cannot fire.

## Live release checks

- Version 3 of the entry protocol requires a client with campus-wide starts and supplies. Older tabs get a refresh prompt on entry. Existing hosted rooms retain their map placements and journal codec until they close. The database row prefix stays at `v2/` so open streams can finish. For a rollback, keep a Worker that understands the new positions until all new-format rooms have closed or expired.
- Create a two-seat room, follow the link from a second session and verify a third entrant gets a full-room message. Check both players can ready up, move, fire, respawn and see the same score. Play to the end, vote for a rematch and leave.
- Repeat with eight guests in a team mode. Check that the ninth guest cannot join. Refresh an active tab and verify its seat and score survive. Inspect the scoreboard for the graphics path, frame rate, latency and received updates per second.
- In a three-person team room, mark with Z. Check the other team cannot see it and the mark expires. Throw with T and verify the same explosion appears for all three players. Confirm an ammo case refills magazines and leaves the grenade count unchanged.
- On a phone, verify the portrait prompt, fullscreen request, landscape controls, one-handed weapon picker and readable pause menu. A browser may deny orientation lock or hide its fullscreen API. Rotate manually if needed.
- Check Free roam in 3D and Lite. Confirm the character starts in third person with empty hands, the camera follows on foot, and no room requests are sent. Toggle fullscreen from home, lobby and the in-game menu. Verify that a return to Practice restores the match camera and HUD.
- Check the credits link and the original direct paths `/walk/` and `/passport/`. Only Free roam appears below the room actions on the home screen.

## Node server

`npm start` binds loopback by default and uses WebSockets at `/ws`. `npm run lan` enables local-network invites. This process keeps rooms in memory and closes them on restart. When hosting behind a TLS proxy, set `PUBLIC_ORIGIN` to the external HTTPS origin and forward WebSocket upgrades. Serve only the generated routes. The server maps `/` to `dist/arena/`, `/passport/` to `dist/campus-passport/` and `/walk/` to `build/walk/index.html`.

### Vercel and AWS

The [split deployment guide](../deploy/aws/README.md) covers the Vercel static bundle, isolated Node game server, private staging checks, operating limits and rollback. It uses a dedicated WebSocket endpoint and keeps the existing local and Sites builds separate.

### Single-origin AWS alternative

For the first deployment, build with `npm run build` and run one Node process. The Node server uses the default WebSocket client in `dist/arena`. The separate `npm run build:site` step builds the Worker client for Sites and D1. Keep that client out of the Node deployment.

With a TLS reverse proxy on the same instance, replace the example origin with the exact HTTPS origin of the game.

```sh
HOST=127.0.0.1 PORT=3001 PUBLIC_ORIGIN=https://game.example.com npm start
```

Forward requests on the same hostname, including the WebSocket upgrade on `/ws`. If an AWS load balancer or a separate container connects to the process, bind to `0.0.0.0` and restrict the backend port to that trusted network path. Use HTTPS for browser access. Keep secrets outside the repository.

Room ownership lives in the Node process. Multiple instances or clustered workers require routing everyone with the same invite to the same room owner. Per-browser stickiness alone can send friends to different servers. Plan for restarts to end active matches. [Local measurements](LOCAL-RESULTS.md) give a starting point for staging, with no guarantee of capacity on a particular instance.
