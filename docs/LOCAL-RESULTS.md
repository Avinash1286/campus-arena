# Local multiplayer measurements

On 30 December 2026, a local comparison at game commit `6e2a283` completed 36 trials with 27 minutes and 15 seconds of measured play. Warm-up, setup and cleanup are additional. The remaining sweep stopped early. An interrupted trial without a final result is excluded. Six trials were flagged for client generation limits. No traffic was sent to the live game.

## What to take to AWS

The existing **Node WebSocket server** passed up to 120 players in one 35-second trial, split across 15 full rooms. At 200 players the simulation fell to 51.31 ticks per second and the generators skipped 13.93% of steps. At 400 players 149 seats received fresh states during measurement. Both larger runs overloaded the shared test setup. The server-only limit and sustained capacity remain unknown. Allow headroom and validate with clients outside the server machine.

The game's public service uses a different backend. The **local Worker and D1** combination passed two of three eight-player runs and one of three sixteen-player runs. Both clean 24-player runs missed the targets. Local D1 emulation, server scheduling and competing CPU use varied between runs. Production capacity cannot be inferred from these timings.

| Backend | Players | Rooms | Passes / eligible trials | Fresh updates per second | p95 gap | p95 input acknowledgement |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Worker + D1 | 8 | 1 | 2 / 3 | 18.35 | 71 ms | 90 ms |
| Worker + D1 | 16 | 2 | 1 / 3 | 14.93 | 140 ms | 368 ms |
| Worker + D1 | 24 | 3 | 0 / 2 | 12.96 | 156.5 ms | 417.5 ms |
| Node | 8 | 1 | 1 / 1 | 20.00 | 53 ms | 36 ms |
| Node | 24 | 3 | 1 / 1 | 20.00 | 55 ms | 38 ms |
| Node | 40 | 5 | 1 / 1 | 20.01 | 55 ms | 38 ms |
| Node | 64 | 8 | 1 / 1 | 19.98 | 61 ms | 56 ms |
| Node | 80 | 10 | 1 / 1 | 19.86 | 67 ms | 66 ms |
| Node | 120 | 15 | 1 / 1 | 19.99 | 61 ms | 54 ms |

Each row summarizes standard eight-seat Flag run combat, with 60 seconds measured for Worker trials and 35 seconds for Node trials. Values are medians of per-run measurements. The third 24-player Worker trial and both 200- and 400-player Node trials had generator limits. The p95 acknowledgement tracks the latest input sequence echoed back from the server. It includes time in the client send queue.

## Diagnostic observations

- In one 40-player instrumented Worker trial, mean gameplay reply time was 600 ms and mean time awaiting the journal append was 542 ms. That measurement includes scheduling, storage, queueing and copying. This path is a strong candidate for optimization.
- Four controlled drills at 8, 16, 24 and 40 players confirmed all 2,904 scheduled shots by per-seat counters. The 40-player drill still had a 986 ms p95 acknowledgement. These counters do not measure hit accuracy.
- With four concurrent two-player Free-for-all rooms, p95 Worker reply time reached 223 ms. Smaller rooms request updates more frequently. Room count and mode affect capacity.

## Conditions

The Linux VM had a four-CPU quota, 16 GiB RAM, an AMD EPYC 7763 host and Node v24.22.3. All servers and simulated clients ran on the same machine. The local Worker used Miniflare 5.20261217.1 and the same release bundle as the Sites checkout. The Node server held rooms in memory. The game allows eight players in each room.

At least 95% of players had to receive 15 fresh updates per second and at least 95% had to see 59 simulation ticks per second. P95 gaps had to stay under 100 ms, p95 response or ping under 150 ms and exchange failures below 0.1%. Stream resets, invalid state, setup problems and cleanup failures also failed the run. See [measurement details and commands](../tools/stress/README.md) and [Node deployment notes](PUBLISHING.md#node-server). No endurance or AWS performance claim is implied.
