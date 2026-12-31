# Campus Arena on Vercel and AWS

[Play the production release](https://campus-arena-lovat.vercel.app/) · [Launch test results](LAUNCH-TEST.md)

Vercel serves the arena, Walk and Passport. The arena opens a secure WebSocket directly to CloudFront at `/ws`. CloudFront connects to Caddy through a VPC origin in Mumbai. Caddy forwards the upgrade to Node on loopback. One Node process owns all rooms, so clients joining by invite and reconnecting reach the same state. Restarting Node ends live matches.

## Generate matching releases

Use the repository's [build prerequisites](../../README.md#build-on-a-fresh-machine), Node 24 and the same checkout for both releases. Run these from the repository root.

```sh
npm ci
npm run build
npm test
python deploy/aws/package.py
npm run build:vercel -- --endpoint=wss://d1mlbtficmu7zr.cloudfront.net/ws
```

Only `dist/vercel` goes to Vercel. The bundle specifies the exact WebSocket endpoint in the HTML and content security policy. Leave the compressed Passport files intact. Serve the package as a static site with its own `vercel.json`. Preview URLs cannot create rooms on the production server. The game accepts only the canonical site origin. Origin checks prevent other browser origins from joining and are separate from authorization for private testing.

## AWS resources

- In `ap-south-1`, the `campus-arena-game` CloudFormation stack uses [host.yml](host.yml) with purpose `game`. It provisions a Graviton instance, encrypted storage, a private release bucket with a three-day lifecycle, a host role and a security group. The host uses its public IPv4 address for outbound management and package downloads. There is no SSH listener exposed. Use Systems Manager Run Command and check the account with STS first.
- CloudFront and Parameter Store are managed separately from the stack. Keep a 64-character random lowercase hex string in the SecureString `/campus-arena/game/origin` and an independent one in `/campus-arena/staging` during tests. Keep both out of logs, client code, release archives and version control.
- The CloudFront VPC origin points to the game instance ARN, using private HTTP on port 8080. The distribution uses the private DNS name, HTTPS-only viewer requests, GET and HEAD, managed CachingDisabled and AllViewerExceptHostHeader policies, an origin read timeout of 60 seconds and zero error cache TTL for 403 and 404. The custom origin header `X-Arena-Origin` must match the first SecureString. Never dump the distribution config to shared logs.
- Install the checked Linux arm64 Node distribution at `/opt/node` and Caddy at `/usr/local/bin/caddy`. Create the unprivileged `arena` user. Upload `build/release/game.tar.gz` to the stack bucket's `release/` prefix, check the printed SHA-256 on the host, then unpack as root into a fresh `/opt/campus-arena`. Preserve the previous matching release pair outside the expiring bucket.

## Staging and promotion

Run the following command from the game release directory on the host through Systems Manager. Supply the instance ID from the stack's Host output. This command replaces the service configuration and restarts the game.

```sh
bash deploy/aws/configure.sh staging https://campus-arena-lovat.vercel.app "$INSTANCE_ID" 30
```

1. Verify anonymous requests to the distribution are rejected. The staging health check requires `X-Arena-Test` with the staging key and returns `X-Arena-Instance` for identity verification. The staging client must verify the pinned host, instance and TLS certificate before it starts.
2. Create a temporary `campus-arena-qa` stack with purpose `qa` in a different availability zone. Keep staging credentials and the test fixture on private hosts. The repository's standard stress tool remains loopback-only.
3. Exercise 10 rooms with eight active seats each for one hour. Check per-room p95 update gaps below 100 ms, p95 input acknowledgments below 125 ms, no unexpected disconnects and at least 95% of seats maintaining 59 simulation ticks and 15 fresh updates per second. Test another 15 minutes with 15 full rooms for spare capacity. These are server and network checks. Measure actual player networks separately.
4. At the current cap, check 30 full rooms, reconnects at capacity and rejection of room 31. Check all six modes and rematches. Save test results before deleting the QA bucket contents and stack. Remove the staging parameter after promotion.
5. After the checks pass, run the same configuration command with `public` and `30`. Publish only the checked static package to the existing Vercel project. Verify the live invite link with two independent browsers, confirm both can play, and check Walk and Passport.

## Optional Free roam voice

The default game release needs no AI permissions. The optional `arena-voice` unit has its own loopback listener at `127.0.0.1:3002`, separate from the game on port 3001. The browser uses the existing CloudFront `/ws` URL with the exact WebSocket subprotocol `arena-roam-v1`. Caddy applies the same origin secret and staging check before selecting the voice service. Both services must check the canonical browser origin. No extra public port, distribution, or browser credentials are needed.

1. Confirm that the voice host can reach Cerebras over HTTPS and Sarvam over secure WebSockets on port 443. Keep `EnableVoice=true` on the Mumbai game stack for Amazon Polly fallback. If enabling it for the first time, review a change set and verify that it adds only `polly:SynthesizeSpeech` restricted to Mumbai. Preserve the other stack parameters and verify the instance is unchanged. QA hosts receive no voice permission.
2. Run `npm run build:voice` and `python deploy/aws/package.py --voice-only`. Upload only `build/release/voice.tar.gz` to the private release prefix. Verify its printed SHA-256 on the host, then unpack it into its own empty directory. Keep a copy of the previous voice package and proxy configuration outside the release bucket for rollback.
3. Provision both keys separately as described below. From the release directory run `bash deploy/aws/configure.sh voice https://campus-arena-lovat.vercel.app` as root via Systems Manager. The origin must match the game configuration. This installs the bundle at `/opt/arena-voice/roam.cjs`, starts the sidecar and validates the new Caddy configuration. The script leaves gameplay and the running proxy untouched.
4. On first installation or a proxy configuration change, check that there are no active rooms or reserved seats before running `systemctl restart arena-proxy`. The Caddy admin endpoint is disabled. A proxy restart closes open sockets. Subsequent bundle-only updates need no proxy restart. If you drained the game with SIGUSR2, remember that it stays in maintenance until restarted.
5. Test both an ordinary game connection and a voice connection on the canonical site. Check that a foreign origin is refused. Verify that the first audio arrives before the end of a streamed reply and that muting preserves captions. Verify that Free roam still works when voice is offline. Stop new paid requests with `systemctl disable --now arena-voice`. To retire voice, revoke both dedicated keys and update the game stack with `EnableVoice=false`.

### Cerebras and Sarvam keys

Cerebras Inkling 2 Small generates the opening and each reply. Each counts toward the shared limit. Sarvam Bulbul v4 Flash streams the generated line when audio is on. If Sarvam cannot start within two seconds of the caption, Polly synthesizes the same line once. The Sarvam key file is optional for a Polly-only deployment. Deploy the voice server before the frontend so existing tabs can still send `ask` while new tabs can also send `greet`. Keep both API keys on the game host, outside the browser, Vercel, Caddy and multiplayer process.

Use a secure secret delivery channel to install two regular files owned by `root:root` with mode `0600`. Each must contain exactly one assignment with the unquoted key. Never paste values into shell commands, Systems Manager command text or logs. Keep local `.env` files out of Git, build artifacts and uploads.

| File | Assignment prefix |
|---|---|
| `/etc/campus-arena/cerebras.env` | `CEREBRAS_API_KEY=` |
| `/etc/campus-arena/sarvam.env` | `SARVAM_API_KEY=` |

Only systemd for `arena-voice` loads these files. The installer checks their ownership, mode and format before replacing the running service and leaves both files untouched. The separate `voice.env` is regenerated with the public origin. For rotation, securely replace the relevant file atomically, restart only `arena-voice`, verify a spoken response, then revoke the previous key. Do not print the process environment for diagnostics.

The default installation strips caller-supplied `X-Arena-Client` and forwards no client identifier. Keep this default unless you have verified that CloudFront **overwrites** a forged `CloudFront-Viewer-Address` on WebSocket upgrades for this distribution. Only then add `--viewer-address` to the voice configuration command on every update. That maps the [CloudFront-provided address and port](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/adding-cloudfront-headers.html) to `X-Arena-Client`. Discard the source port for rate limiting. Never use the viewer's `X-Forwarded-For` as identity.

The voice service uses the EC2 role through IMDSv2 for Polly fallback. Keep the game unit restricted to loopback and the proxy blocked from instance metadata. The voice unit sets `VOICE_DAILY_LIMIT=300` and keeps its local counter in `/var/lib/arena-voice` across service restarts. Preserve this directory during upgrades and rollbacks. Replacing the host resets local state. The limit covers requests on this host only. Monitor usage separately in Cerebras, Sarvam and AWS.

## Operations

- Read `journalctl -u arena -o cat` via Systems Manager. Every 30 seconds the service reports active rooms, connected players, reserved seats, CPU as a percent of one core, p95 tick work and event-loop delay. For a healthy endpoint, `GET /healthz` through CloudFront returns `ok`. A regular HTTPS request cannot exercise the WebSocket protocol.
- Before upgrades, stop new room creation with `systemctl kill --kill-who=main --signal=SIGUSR2 arena`. Wait for the journal to report zero rooms. Reconnects remain available until the room ends. Restarting resets drain mode. For rollback, restore the previous game archive and configuration, then promote its matching Vercel deployment.
- The public limit is `MAX_ROOMS=30`, up to 240 seats with eight players per room. Smaller rooms still count as one room each. Reserved reconnect seats also count toward capacity. If a single core saturates, design room ownership and routing before adding Node processes. A larger instance alone does not parallelize the simulation.
- AWS credits offset eligible charges until used or expired. Check AWS Budgets, the credits balance and data transfer regularly. Alerts can lag and do not impose a hard spending limit. To retire the service, drain rooms, remove the public entry point, disable and remove the distribution and VPC origin, clear only the project release bucket, delete the game stack, and remove its remaining parameter and budgets.

## Launch costs

The Mumbai c8g.large, 16 GiB gp3 volume and public IPv4 total about $44.51 per 730 hours at the launch rates, before traffic, taxes and other usage. The [CloudFront pay-as-you-go pricing](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/) includes a shared monthly viewer transfer allowance. [WebSocket traffic toward the origin](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/billing-and-usage-interpreting.html) is billed separately. The initial account-wide alert thresholds are $25, $40 and $50 gross monthly cost, $0.01 and $1 monthly after credits, and 500, 800 and 950 GB per month for the selected outbound transfer usage types.
