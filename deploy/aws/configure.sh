#!/bin/bash
# Run as root on the game host after unpacking the release. Switching the
# admission limit restarts Node, so drain active rooms before running this.
set -euo pipefail
dir=/etc/campus-arena

# Run this branch from the separately extracted voice release. Neither the
# game process nor Caddy may restart here while players are connected.
if [[ ${1:-} = voice ]]; then
  [[ $# = 2 || ( $# = 3 && $3 = --viewer-address ) ]] || exit 2
  [[ "$2" =~ ^https://[a-z0-9-]+\.vercel\.app$ ]] || exit 2
  grep -Fxq "PUBLIC_ORIGIN=$2" "$dir/game.env"
  # Validate provisioned keys without printing them. A host with no Sarvam
  # file can still run on Polly using its existing instance role.
  for provider in cerebras sarvam; do
    keyfile="$dir/$provider.env"
    if [[ $provider = sarvam && ! -e "$keyfile" && ! -L "$keyfile" ]]; then continue; fi
    variable="${provider^^}_API_KEY"
    if [[ ! -f "$keyfile" || -L "$keyfile" || $(stat -c '%u:%g:%a:%h' -- "$keyfile") != 0:0:600:1 ]] ||
       ! LC_ALL=C awk -v name="$variable" 'NR != 1 || $0 !~ ("^" name "=[A-Za-z0-9_.+/=-]+$") {bad=1} END {exit (bad || NR != 1)}' "$keyfile"; then
      echo "Voice requires a root:root mode 0600 $provider.env containing only $variable." >&2
      exit 1
    fi
  done
  cd "$(dirname "${BASH_SOURCE[0]}")/../.."
  unit=arena-voice
  app=/opt/arena-voice
  /opt/node/bin/node --check build/release/roam.cjs
  install -d -m 755 "$app"
  install -m 644 build/release/roam.cjs "$app/roam.cjs.new"
  mv -f "$app/roam.cjs.new" "$app/roam.cjs"
  install -m 644 deploy/aws/arena-voice.service /etc/systemd/system/
  umask 077
  printf 'PUBLIC_ORIGIN=%s\n' "$2" > "$dir/voice.env"
  systemctl daemon-reload
  systemctl enable "$unit"
  systemctl restart "$unit"
  for ((i=0; i<10; i++)); do
    if (exec 3<>/dev/tcp/127.0.0.1/3002) 2>/dev/null; then break; fi
    sleep 1
  done
  (( i < 10 ))
  systemctl is-active "$unit"

  # Only enable the mapping once the origin request policy has been
  # verified to replace CloudFront-Viewer-Address on WebSocket upgrades.
  mapping='header_up -X-Arena-Client'
  if [[ ${3:-} = --viewer-address ]]; then
    mapping='header_up X-Arena-Client {http.request.header.CloudFront-Viewer-Address}'
  fi
  changed=false
  if ! grep -Fxq "$mapping" "$dir/voice-client.caddy" 2>/dev/null; then
    printf '%s\n' "$mapping" > "$dir/voice-client.caddy"
    chmod 644 "$dir/voice-client.caddy"
    changed=true
  fi
  ORIGIN_KEY=validation TEST_KEY=validation /usr/local/bin/caddy validate --adapter caddyfile --config deploy/aws/Caddyfile
  if ! cmp -s deploy/aws/Caddyfile "$dir/Caddyfile"; then
    install -m 644 deploy/aws/Caddyfile "$dir/Caddyfile"
    changed=true
  fi
  if [[ $changed = true ]]; then
    echo 'Proxy configuration changed. Restart arena-proxy only after checking for active rooms.'
  fi
  exit 0
fi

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
install -d -m 755 "$dir"
install -m 644 deploy/aws/Caddyfile "$dir/Caddyfile"
install -m 644 deploy/aws/arena.service deploy/aws/arena-proxy.service /etc/systemd/system/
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
