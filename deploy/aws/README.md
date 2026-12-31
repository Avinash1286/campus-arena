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

## Operations

- Read `journalctl -u arena -o cat` via Systems Manager. Every 30 seconds the service reports active rooms, connected players, reserved seats, CPU as a percent of one core, p95 tick work and event-loop delay. For a healthy endpoint, `GET /healthz` through CloudFront returns `ok`. A regular HTTPS request cannot exercise the WebSocket protocol.
- Before upgrades, stop new room creation with `systemctl kill --kill-who=main --signal=SIGUSR2 arena`. Wait for the journal to report zero rooms. Reconnects remain available until the room ends. Restarting resets drain mode. For rollback, restore the previous game archive and configuration, then promote its matching Vercel deployment.
- The public limit is `MAX_ROOMS=30`, up to 240 seats with eight players per room. Smaller rooms still count as one room each. Reserved reconnect seats also count toward capacity. If a single core saturates, design room ownership and routing before adding Node processes. A larger instance alone does not parallelize the simulation.
- AWS credits offset eligible charges until used or expired. Check AWS Budgets, the credits balance and data transfer regularly. Alerts can lag and do not impose a hard spending limit. To retire the service, drain rooms, remove the public entry point, disable and remove the distribution and VPC origin, clear only the project release bucket, delete the game stack, and remove its remaining parameter and budgets.

## Launch costs

The Mumbai c8g.large, 16 GiB gp3 volume and public IPv4 total about $44.51 per 730 hours at the launch rates, before traffic, taxes and other usage. The [CloudFront pay-as-you-go pricing](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/) includes a shared monthly viewer transfer allowance. [WebSocket traffic toward the origin](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/billing-and-usage-interpreting.html) is billed separately. The initial account-wide alert thresholds are $25, $40 and $50 gross monthly cost, $0.01 and $1 monthly after credits, and 500, 800 and 950 GB per month for the selected outbound transfer usage types.
