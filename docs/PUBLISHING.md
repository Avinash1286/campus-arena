# Campus Arena deployment

The public game and original solo modes share one origin. Each invitation contains a random room code in the URL fragment. Session storage keeps the reconnection token separate from the invite. The server exposes nicknames to the other player. There is no public room list.

## Hosted game

Run `npm ci`, `npm run build`, `npm test` and `npm run build:site`. The hosted build places the menu, arena assets, Passport and offline walk in `dist/client`. The ES module at `dist/server/index.js` handles same-origin POST requests to `/api/duel`. The D1 binding is `DB`. Include the hosting manifest, root `drizzle/` migrations with their journal, and the built output in the Sites package. Keep private records and the full upstream history out of the deployment.

Each active client polls for state and sends inputs. The Worker advances the same 30 Hz simulation as the local server. Concurrent updates use a version check and retry. The room row stores seats, names, tokens, input acknowledgements and match state. The last explicit leave deletes the row. Idle rows expire after 30 minutes and are cleaned up on room creation. This design targets casual 1v1 play. Network delay and database contention affect response time. Hits use server positions at the simulation tick with no latency rewind.

Confirm the live database has the `duel_rooms` table. From two separate browser sessions create a room, follow the invite, verify a third entrant is rejected, ready up and score. Confirm both clients see the same score. Check respawn, reconnect, leave and a new room. Exercise both graphics modes and solo links. Check [third-party notices](../THIRD_PARTY_NOTICES.txt) and review [permissions](PERMISSIONS.md) when distribution changes.

## Node server

`npm start` binds loopback by default and uses WebSockets at `/ws`. `npm run lan` enables local-network invites. This process keeps rooms in memory and closes them on restart. If hosting it behind a TLS proxy, set `PUBLIC_ORIGIN` to the external HTTPS origin and forward WebSocket upgrades to that process. Serve only the generated routes. The server maps `/` to `dist/arena/`, `/passport/` to `dist/campus-passport/` and `/walk/` to `build/walk/index.html`.
