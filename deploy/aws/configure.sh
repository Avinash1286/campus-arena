#!/bin/bash
# Run as root on the game host after unpacking the release. Switching the
# admission limit restarts Node, so drain active rooms before running this.
set -euo pipefail
cd /opt/campus-arena
case "${1:-}" in
  staging|public) mode="$1" ;;
  *) exit 2 ;;
esac
[[ "$2" =~ ^https://[a-z0-9-]+\.vercel\.app$ && "$3" =~ ^i-[0-9a-f]{17}$ ]]
[[ "$4" = 30 || "$4" = 10 || ( "$4" = 15 && "$mode" = staging ) ]]
export AWS_DEFAULT_REGION=ap-south-1
parameter() {
  local key
  key=$(aws ssm get-parameter --name "/campus-arena/$1" --with-decryption --query Parameter.Value --output text)
  [[ "$key" =~ ^[0-9a-f]{64}$ ]] || return 1
  printf '%s' "$key"
}
origin=$(parameter game/origin)
if [[ "$mode" = staging ]]; then
  test_key=$(parameter staging)
fi
dir=/etc/campus-arena
install -d -m 755 "$dir"
install -m 644 deploy/aws/Caddyfile "$dir/Caddyfile"
install -m 644 deploy/aws/*.service /etc/systemd/system/
umask 077
printf 'PUBLIC_ORIGIN=%s\nMAX_ROOMS=%s\n' "$2" "$4" > "$dir/game.env"
printf 'ORIGIN_KEY=%s\n' "$origin" > "$dir/proxy.env"
if [[ "$mode" = staging ]]; then
  printf 'TEST_KEY=%s\n' "$test_key" >> "$dir/proxy.env"
  printf '%s\n' 'header X-Arena-Test {$TEST_KEY}' > "$dir/access.caddy"
  printf 'header X-Arena-Instance %s\n' "$3" > "$dir/identity.caddy"
else
  printf '%s\n' 'method GET HEAD' > "$dir/access.caddy"
  printf '%s\n' 'header -Server' > "$dir/identity.caddy"
fi
chmod 644 "$dir/"*.caddy
systemctl daemon-reload
systemctl enable arena arena-proxy
systemctl restart arena
curl --retry 5 --retry-all-errors --silent --fail http://127.0.0.1:3001/healthz
systemctl restart arena-proxy
sleep 2
systemctl is-active arena arena-proxy
[[ $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/healthz) = 403 ]]
