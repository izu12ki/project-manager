#!/usr/bin/env bash
# E2E 用: 空のローカル D1 にマイグレーション → ビルド → vite preview（本番と同じ workerd でビルド結果を動かす）
# 開発者の .dev.vars とローカル D1 に影響されないよう、モード e2e でビルドし（.dev.vars.e2e だけを読む）、
# D1 などの状態は専用のディレクトリ（vite.config.ts の localState: .cloudflare/e2e-state）に置く
set -euo pipefail
cd "$(dirname "$0")/.."

ENV_FILE=.dev.vars.e2e
STATE=.cloudflare/e2e-state
rm -rf "$STATE"
cat >"$ENV_FILE" <<VARS
BETTER_AUTH_SECRET=e2e-secret-e2e-secret-e2e-secret-0123
BETTER_AUTH_URL=http://localhost:4173
MAIL_PROVIDER=console
VARS
trap 'rm -f "$ENV_FILE"' EXIT

# マイグレーションの適用とビルドは互いに使わないので、並行して進める
{ pnpm db:sync && node scripts/d1.ts migrate --local --persist-to "$STATE" >&2; } &
MIGRATE_PID=$!
trap 'kill $MIGRATE_PID 2>/dev/null || true; rm -f "$ENV_FILE"' EXIT

pnpm exec vite build --mode e2e
# 失敗していれば set -e でここで止まる
wait $MIGRATE_PID
# .dev.vars.e2e は preview の起動時に読まれる。終わるまで消さない
pnpm exec vite preview --mode e2e --port 4173 --strictPort &
PREVIEW_PID=$!
trap 'kill $PREVIEW_PID 2>/dev/null || true; rm -f "$ENV_FILE"' EXIT
wait $PREVIEW_PID
