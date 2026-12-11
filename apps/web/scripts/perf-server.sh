#!/usr/bin/env bash
# CPU 時間の計測用: モード perf でビルドして vite preview（本番と同じ workerd でビルド結果を動かす）を http://localhost:4174 で動かす。
# 計測は別のシェルで node scripts/cpu-profile.ts を実行する（使い方はそのファイルの先頭）。
#
#   pnpm perf:server              # 前回の DB（.cloudflare/perf-state）をそのまま使う
#   pnpm perf:server data.sql     # DB を作り直し、マイグレーションの後に data.sql を流す
#
# 開発用の .dev.vars とローカル D1 には影響しない（E2E と同じく .dev.vars.perf と専用の状態のディレクトリで分ける）
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE=.dev.vars.perf
STATE=.cloudflare/perf-state
SEED="${1:-}"

cat >"$ENV_FILE" <<VARS
BETTER_AUTH_SECRET=perf-secret-perf-secret-perf-secret-0123
BETTER_AUTH_URL=http://localhost:4174
MAIL_PROVIDER=console
VARS
trap 'rm -f "$ENV_FILE"' EXIT

if [ -n "$SEED" ]; then
	SEED="$(cd "$(dirname "$SEED")" && pwd)/$(basename "$SEED")"
	rm -rf "$STATE"
fi
pnpm db:sync
node scripts/d1.ts migrate --local --persist-to "$STATE" >&2
if [ -n "$SEED" ]; then
	node scripts/d1.ts file --local --persist-to "$STATE" "$SEED"
fi

pnpm exec vite build --mode perf
CF_SEND_TELEMETRY=false pnpm exec vite preview --mode perf --port 4174 --strictPort
