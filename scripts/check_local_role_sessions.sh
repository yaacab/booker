#!/usr/bin/env bash
# One-shot local-only proof. Does not launch a persistent service or expose LAN.
set -euo pipefail
umask 077
# Deliberate obsolete settings only in a freshly retired isolated proof. No
# gateway exists to enable. Ordinary proof remains the default.
legacy_flag=0
case "${1:-}" in
  "") ;;
  --retirement-misconfig) legacy_flag=1 ;;
  *) echo 'Unknown proof option.'; exit 1 ;;
esac
[[ $# -le 1 ]] || { echo 'Unexpected proof arguments.'; exit 1; }
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
for source in "$root" "$root/apps/api" "$root/apps/web"; do
  for dotenv in .env .env.local .env.test .env.test.local .env.development .env.development.local .env.production .env.production.local; do
    if [[ -e "$source/$dotenv" || -L "$source/$dotenv" ]]; then
      printf '%s\n' 'Refusing checkout containing active dotenv files.'
      exit 1
    fi
  done
done
[[ -x "$root/apps/api/.venv/bin/python" && -x "$root/apps/web/node_modules/.bin/playwright" ]] || {
  echo 'Missing local installed dependencies.'; exit 1;
}
scratch=$(mktemp -d /tmp/booker-role-sessions-XXXXXX)
build_dir=".next-e2e-role-sessions-${scratch##*-}"
[[ ! -e "$root/apps/web/$build_dir" && ! -L "$root/apps/web/$build_dir" ]] || {
  echo 'Refusing existing proof build directory.'; rmdir "$scratch"; exit 1;
}
trap 'rm -rf -- "$scratch" "$root/apps/web/$build_dir"' EXIT
mkdir "$scratch/uploads"
cd "$root/apps/web"
# No inherited service secrets, demo gateway, non-loopback hosts, production DB,
# external payment, transport, or existing service reuse.
if flock -w 300 /tmp/booker-dec26-ux-ci.lock env -i HOME="$HOME" PATH="$PATH" LANG=C.UTF-8 \
  NEXT_TELEMETRY_DISABLED=1 BOOKER_RUNTIME_ENV=test BOOKER_ALLOW_DEMO_SEED=1 \
  BOOKER_PAYMENT_PROVIDER=stub BOOKER_EMAIL_PROVIDER=disabled BOOKER_SMS_PROVIDER=disabled BOOKER_PUSH_PROVIDER=disabled \
  BOOKER_DEMO_GATEWAY="$legacy_flag" NEXT_PUBLIC_DEMO_CABINETS="$legacy_flag" BOOKER_RETIRED_GATEWAY_MISCONFIG_PROOF="$legacy_flag" BOOKER_EVENT_BUILD_PREVIEW_ENABLED=0 \
  NEXT_PUBLIC_BOOKER_EVENT_BUILD_PREVIEW_ENABLED=0 BOOKER_LOCAL_ROLE_SESSION_PROOF=1 \
  BOOKER_ROLE_SESSION_PROOF_DIR="$scratch" BOOKER_API_URL=http://127.0.0.1:48956 \
  NEXT_PUBLIC_API_URL=http://127.0.0.1:48956 BOOKER_INTERNAL_API_URL=http://127.0.0.1:48956 \
  BOOKER_E2E_WEB_URL=http://127.0.0.1:43956 BOOKER_CORS_ORIGINS=http://127.0.0.1:43956 \
  BOOKER_DATABASE_URL="sqlite:///$scratch/app.sqlite" BOOKER_UPLOAD_DIR="$scratch/uploads" \
  BOOKER_E2E_TOKEN_CACHE="${scratch}/unused-cache.json" BOOKER_E2E_NEXT_DIST_DIR="$build_dir" \
  PYTHONPATH="$root/apps/api" E2E_REQUIRE_API=1 node_modules/.bin/playwright test \
  --config=playwright.local-role-sessions.config.ts --output="$scratch/results" --reporter=line \
  >"$scratch/private-run.log" 2>&1; then
  echo 'PASS: 3 browser scenarios (three ordinary role sessions restored despite stale demo keys; staff MFA, public catalogue, retired gateway); private state removed.'
else
  # Raw errors may include fixture values; never print them to terminal/chat.
  echo 'FAIL: local session proof did not complete; private scratch removed.'
  exit 1
fi
