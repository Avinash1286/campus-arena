# Campus Arena launch checks

On December 30, 2026, an isolated client in Mumbai zone B played against the game server in zone A. Both ran on EC2 c8g.large. Each client used a TLS WebSocket through the deployed CloudFront distribution and Caddy. Anonymous clients were denied during the tests. The generator used the game's network and prediction code without graphics.

## Full rooms

| Eight-player Flag Run rooms | 10 | 15 |
|---|---:|---:|
| Players | 80 | 120 |
| Measured duration | 60 min | 15 min |
| Active rounds per player | 20 | 5 |
| Rematches across all rooms | 190 | 60 |
| Median simulation ticks/s | 60 | 60 |
| Minimum fresh updates/s per player | 20 | 20 |
| P95 update gap | 52 ms | 52 ms |
| P95 input acknowledgment | 34 ms | 37 ms |
| Slowest room's p95 input acknowledgment | 38 ms | 39 ms |
| P99 input acknowledgment | 38 ms | 39 ms |
| Longest update gap | 766 ms | 318 ms |
| Unexpected disconnects, missing seats or protocol failures | 0 | 0 |
| Game payload to players | 14.90 GB | 5.63 GB |
| Game payload from players | 2.19 GB | 0.81 GB |

The 10-room run included 4,950,615 input acknowledgments and 5,664,632 update gaps. The program measured the time between sending a command and receiving a snapshot acknowledging it. Network ping alone understates this delay. The slowest p95 across 30-second windows on any of the three client processes was 38 ms for acknowledgment and 52 ms for update gaps. Occasional stalls were longer, so these figures do not guarantee results on every connection.

The host reported up to 19% of one core with 80 players and 24% with 120 players in 30-second samples. The largest sampled p95 for tick work was 4.42 ms and 4.13 ms respectively. The budget for a simulation step at 60 Hz is 16.67 ms. A full 80-player hour moved roughly 17.1 decimal GB in both directions combined before protocol overhead. The original launch limit was 10 rooms.

## Internet connection

A separate 30-second trial from the development computer used the same private distribution with one room and eight players. It averaged 20 updates per second with a 59 ms p95 update gap, 55 ms p95 ping and 87 ms p95 input acknowledgment. Mobile networks and distant locations can differ.

## Admission and rematches

The final private trial ran eight players in each of ten rooms across all six game modes with the launch limit in effect. The server refused room 11. Ten deliberately disconnected clients rejoined their existing seats and received fresh input acknowledgments within 105 ms. All ten rooms finished naturally. The 80 clients entered the next round within 18 ms of one another. The worst room measured 52 ms for p95 update gaps and 38 ms for p95 acknowledgments.

## Public verification

After promotion, two anonymous Chromium sessions at [Campus Arena](https://campus-arena-lovat.vercel.app/) created and joined a room via an invite, played, checked both scores and respawned. The clients displayed 54 ms and 49 ms round-trip times. Both left explicitly. The server returned to zero occupied rooms. A WebSocket handshake from an unrelated browser origin received HTTP 403.

All 50 public files matched the local release byte for byte. Walk loaded textures and responded to keyboard input. Passport loaded textures and awarded its first stamp. The browser test reported no errors. The temporary load-test stack and staging parameter were removed.

## Increase to 30 rooms

The public service now accepts 30 rooms with up to eight players per room. A 210-second test ran 240 clients and an isolated copy of the deployed game simulation on the same Mumbai instance using loopback WebSockets. All 30 rooms rematched. All players maintained 60 simulation ticks and 20 updates per second. There were zero unexpected disconnects. P95 input acknowledgment was 36 ms, the slowest room measured 39 ms and the overall p95 update gap was 53 ms.

This measured server capacity without CloudFront or public internet transit. The largest end-to-end test through CloudFront remains 120 simulated players. A separate local regression confirmed room 31 was rejected and a reconnect succeeded with all 240 seats occupied. After the change, two public browser sessions played through CloudFront and displayed round-trip times of 50 ms and 53 ms.

## Campus Hunt release

The protocol 4 candidate ran in a private network namespace on the Mumbai host on December 30, 2026 UTC. Both Flag Run tests used the candidate world and client networking code with simulated input. These timings include the server and test clients on the same machine. Internet transit, CloudFront and rendering add other delays.

| Measurement | 10 full rooms | 30 full rooms |
|---|---:|---:|
| Simulated players | 80 | 240 |
| Measured seconds | 60 | 210 |
| Minimum simulation ticks/s | 60 | 60 |
| Minimum client updates/s | 20 | 20 |
| P95 update gap | 52 ms | 53 ms |
| P95 input acknowledgement | 34 ms | 38 ms |
| Slowest room's p95 acknowledgement | 36 ms | 42 ms |
| Lost connections | 0 | 0 |

All 30 rooms rematched during the longer test. AWS reported zero active or reserved seats immediately before and after disabling new room creation. The previous server directory was retained for rollback. Two public Chromium sessions connected through CloudFront, approached from cover, saw each other's names, scored, respawned and left. Their displayed round trips were 54 ms and 52 ms. The server returned to zero rooms.

The public Hunt check covered an idle player being found and defeated, a new round with seven bots and a return to ordinary Practice. Both modes run on the player's device without taking a multiplayer seat.

## Mobile client checks

On December 31, 2026, Chromium touch emulation covered six landscape sizes from 640×276 through 1024×768, including a notched phone. All interactive HUD targets tested were at least 44×44 CSS pixels and did not overlap. The shortest window required a short swipe to reach Equip. Rotating back to landscape restored the match menu.

The multiplayer check confirmed that two thumbs could move, raise the sights, shoot and continue tracking at 4× CPU slowdown. Separate checks covered a dedicated look finger taking priority over Fire, a fourth finger jumping, cancellation and opening the menu. The simulation tests also covered a trigger tap shorter than one displayed frame.

The local Campus Hunt benchmark used two moving contacts, seven bots, a viewport of 800×360 at device scale factor 2 and 5.25 seconds of play per sample. These results are specific to the test computer. CPU throttling leaves the desktop GPU available and does not model a phone's memory or thermal limits.

| Graphics | Normal FPS | FPS with 4× CPU slowdown | Median frame interval with slowdown |
|---|---:|---:|---:|
| Auto, WebGL 2 | 58.7 | 29.4 and 34.8 | 33.3 and 33.2 ms |
| Lite, software | 60.1 | 19.3 and 18.8 | 50 and 50 ms |

The table uses runs with other heavy work paused. A separate Lite run during packaging and deployment work measured 14.4 and 14.1 FPS with slowdown. All runs reported zero stick bounds reads after initial contact. Repeat using `npm run bench:mobile` and `npm run bench:mobile -- --auto` after building the local arena. The sample is too short to establish sustained frame rate on real phones.

AWS reported zero rooms, seats and connections before the Vercel update. The public multiplayer test verified simultaneous movement, aiming, tracking and firing at 4× CPU slowdown. All 51 public files matched the local package. A separate match verified scoring, respawning and leaving, followed by a Practice check. AWS returned to zero rooms, seats and connections without a game server restart.
