# Campus Arena multiplayer stress tests

This directory tests the release multiplayer paths on **loopback only**. Every trial starts a private server on an OS-assigned port, waits for real seats to play, records traffic, requests a normal leave, checks cleanup and closes the server. The harness has no remote host option, needs no credentials and never deploys the game. Miniflare uses a disposable local database and disables external location lookup.

## Get started

Use Node 24 LTS on a recent Linux machine. Node 22.19 or newer on the 22.x line also meets the declared minimum. For a complete game checkout, follow the root build instructions, then run `npm run build:site` to build `dist/server/index.js`. The standalone stress kit already contains the release Worker, world, server sources and migrations. It needs no game build or asset downloads.

From the project root, install the locked dependencies.

```sh
npm ci --omit=dev
npm ci --prefix tools/stress
node --test tools/stress/metrics.test.cjs
node tools/stress/run.cjs --rooms=1 --seconds=60 --warm=10 --out=baseline.json
```

The first command can be skipped when the main game dependencies are already installed. Run one load trial at a time on an otherwise idle machine. The local Worker can make many disk writes during long trials. Stop the supervisor with Ctrl+C if needed.

For a sweep, choose a **new** results directory for each series. The suite runs trials in sequence. It records failed quality checks and stops on a startup error. The output directory for the report itself should sit outside the folder of raw JSON trials.

```sh
node tools/stress/suite.cjs boundary results
node tools/stress/summarize.cjs results capacity
```

Open `capacity.html` offline, or inspect `capacity.csv` for individual runs and `capacity-groups.csv` for medians. The generated report uses no external assets. The suite names are `boundary`, `duels`, `drill` and `node`. The Node sweep includes 200 and 400 players and may saturate the client machine.

### Individual trials

```sh
node tools/stress/run.cjs --rooms=4 --seats=2 --mode=solo --seconds=45 --warm=9
node tools/stress/run.cjs --rooms=2 --seconds=45 --warm=8 --profile
node tools/stress/run.cjs --rooms=1 --delay=80 --jitter=5 --seconds=60
node tools/stress/run.cjs --rooms=1 --http --seconds=60
node tools/stress/run.cjs --rooms=1 --seconds=600 --warm=10
node tools/stress/run.cjs --rooms=15 --backend=node --jobs=3 --seconds=35 --warm=7
```

Add `--out=some-new-file.json` to keep results. With no output path, stdout contains JSON and stderr carries progress. The process exit code indicates whether the trial could run. Check `pass`, `fail` and `error` in the result itself for quality and failure reasons. Output paths must be new JSON files. Only load trusted results into the offline reporter.

| Option | Default | Meaning |
| --- | --- | --- |
| `--backend` | `worker` | Worker plus one local D1 database, or `node` for the existing in-memory WebSocket server |
| `--rooms` | 1 | Concurrent independent rooms, 1–128 |
| `--seats` | 8 | Active clients per room, 2–8 |
| `--seconds` | 30 | Measured window, 5–7200 s |
| `--warm` | 5 | Warm-up after all seats start playing, 1–60 s |
| `--jobs` | 2 | Client processes, 1–4, capped at room count |
| `--mode` | `flags` | `solo`, `teams`, `posts`, `shift`, `flags`, `collect`, or `mix` to rotate modes by room |
| `--scenario` | `combat` | `drill` tests single scheduled trigger presses for at most 60 s |
| `--delay` | 0 | Added round-trip latency in ms, 0–500 |
| `--jitter` | 0 | Independent one-way uniform jitter in ms, 0–100, delays floored at zero |
| `--http` | off | Force the Worker's HTTP fallback |
| `--profile` | off | Diagnostic Worker wrapper measuring D1 calls |
| `--light` | off | Skip only movement and contacts on load clients to diagnose generator saturation |

## What the runner measures

The clients use the game's networking, compact wire codec, prediction, real HTTP and WebSocket connections and 60 Hz controls. They aim at opponents, fire in bursts, strafe, crouch, jump, rotate through the six weapons, reload, throw grenades and re-vote after each match. The standard workload uses Flag run because combat is sustained, even if the scripted players never capture a flag. Different maps within the campus, player assignments and host scheduling vary by run. The test omits the rendering loop, so view ticks come from the last authoritative state. It does not measure browser FPS, real user aim, regional network conditions, packet loss, login traffic, CDN downloads or D1 service quotas.

Fresh update rate counts only new simulation ticks received by each seat during active play. The tick rate measures **simulated time** over elapsed time between first and last received states. A server can advance by 60 ticks per second via catch-up and still present a visibly choppy game. Input acknowledgement age measures elapsed time from generating the latest sequence acknowledged by the server to receiving that state. It may skip merged or superseded inputs. This is a useful cross-backend signal alongside the gap between updates.

Worker reply time measures successful game requests over the stream and HTTP. Node pushes state independently, so its RTT column measures periodic pings. Compare cross-backend input acknowledgements and fresh updates. Pooled timing histograms use millisecond bins rounded up with an overflow bin at 5000 ms. Maxima retain the uncapped measurement. HTTP errors, WS status errors and unacknowledged requests at stream reset count as failed exchanges. In-flight work at the end of the measurement window stays out of the completed denominator. Initial join and ready traffic are measured separately. Socket resets include automatic fallbacks. A reset can recover without losing a player's seat.

In a drill, every player aims high, moves laterally and taps the Bison once per second. The 65-round magazine avoids reloads. The last two seconds are left for acknowledgements. The comparison uses each seat's authoritative shot counter and the number of scheduled presses. No shot count alone proves correct hit registration. In combat, the difference between speculative local muzzle flashes and server counters can include intervening deaths, reloads, corrections and window boundaries.

### Scoring a trial

- At least 95% of seats receive 15 or more fresh states per second. At least 95% observe simulation progress of 59 or more ticks per second.
- P95 update gaps stay below 100 ms. P95 successful request time or Node ping stays below 150 ms.
- Fewer than 0.1% of exchanges fail, with zero stream resets, lost seats, protocol errors or reversed ticks.
- Each seat participates for at least 65% of the measured window, allowing round transitions. Setup and cleanup must succeed. A drill must match the expected shot count on every seat.
- Generator quality is assessed independently. A run is flagged if over 0.5% of local control steps were skipped, p95 client scheduling lag exceeded 16 ms or any one client process consumed over 90% of one CPU. Inspect these separately and repeat with independent hardware before attributing a limit to the server.

These are engineering thresholds for this benchmark. They are adjustable criteria for acceptable play. The report keeps all trials and summarizes unflagged ones, including failures. The aggregate table shows the median of each per-trial metric, including per-trial p95s, with equal weight for each run. It does not pool unrelated trials. Runs split into groups by workload and room layout. The main result uses only uninstrumented Worker combat runs without added delay or forced fallback.

## Diagnostics

`--profile` measures elapsed time around each D1 append, checkpoint and other call. This includes scheduling, queueing, SQL execution and data transfer. Calls overlap and cannot be summed as CPU time. A diagnostic run uses an in-process wrapper around the unchanged release module. It stays separate from baseline capacity measurements.

`--light` replaces local position prediction with a copy and omits client-side contact correction. It runs the original weapon timing, pulses, transport and server simulation. Confirm input generation with the unit tests. Flag this as a throughput control when reporting it.

CPU use is expressed in percent of one core. Linux resource samples assume 100 ticks per second in procfs. RSS includes the whole workerd process and local database emulator or the Node host. The cgroup includes client jobs and any other activity on the machine. VM steal and I/O wait are host-wide signals. The public platform may use different storage, concurrency, latency and CPU limits. Establish a service-level target on an authorized staging copy before relying on a launch limit.
