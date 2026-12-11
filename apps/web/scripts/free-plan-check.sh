#!/usr/bin/env bash
# Workers の無料プラン（1 リクエストの CPU 時間 10ms）で動くかを確かめる。
# CPU 時間の上限を 10ms にした検証用の Worker（cloudflare.config.ts のモード free-check）と、
# 専用の D1・R2 を作り、E2E のシナリオをその Worker に向けて流しながら wrangler tail で CPU 時間を記録する。
#
#   CLOUDFLARE_ACCOUNT_ID=... bash scripts/free-plan-check.sh            # 作り直して E2E を流し、終わったら Worker を消す
#   CLOUDFLARE_ACCOUNT_ID=... bash scripts/free-plan-check.sh --keep     # Worker を残す（続けて手で試すとき）
#   CLOUDFLARE_ACCOUNT_ID=... bash scripts/free-plan-check.sh --delete   # 検証用の Worker・D1・R2 を消す
#
# E2E のアカウントのパスワードはリポジトリにあるので、Worker を残したままにしないこと（誰でも管理者でログインできる）
#
# 本番の Worker・D1・R2 には触れない。検証用の名前は必ず -free-check を含む（cloudflare.config.ts の FREE_CHECK）。
# 結果は .cloudflare/free-check/ に残る（tail.json と、route ごとの集計の summary.txt）。
# Paid のアカウントでは CPU の上限（limits.cpuMs）を 10ms にして出す。無料プランのアカウントでは上限を設定できないので、
# 付けずに出す（無料プランの 10ms がそのまま効く）。どちらも「たまに超える分は許される」のは本番と同じ
set -euo pipefail
cd "$(dirname "$0")/.."

: "${CLOUDFLARE_ACCOUNT_ID:?CLOUDFLARE_ACCOUNT_ID を指定してください}"
export CF_SEND_TELEMETRY=false WRANGLER_SEND_METRICS=false

NAME=project-manager-free-check
DB_NAME=project-manager-free-check
BUCKET=project-manager-free-check-attachments
OUT=.cloudflare/free-check
for n in "$NAME" "$DB_NAME" "$BUCKET"; do
	[[ "$n" == *-free-check* ]] || { echo "検証用の名前ではありません: $n" >&2; exit 1; }
done

cf() { pnpm exec cf "$@"; }
# cf deploy --mode は SvelteKit のビルドでは使えない（vite build に --mode を渡せない）ので、
# モード free-check で自分でビルドし、その Build Output を --prebuilt で出す（記録されたモードの設定で出る）
build() { pnpm exec vite build --mode free-check >"$OUT/build.log" 2>&1 || { cat "$OUT/build.log" >&2; exit 1; }; }
# 検証用の D1 の ID（無ければ空）
db_id() {
	cf d1 list --name "$DB_NAME" --fields uuid name |
		node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.parse(s).find((d) => d.name === process.argv[1])?.uuid ?? ""))' "$DB_NAME"
}

if [ "${1:-}" = "--delete" ]; then
	cf workers delete "$NAME" --force || true
	ID=$(db_id)
	[ -n "$ID" ] && { cf d1 delete "$ID" --force || true; }
	cf r2 buckets delete "$BUCKET" --force || true
	exit 0
fi

mkdir -p "$OUT"
# 出す前に、検証用の設定が検証用の名前だけを指していることを確かめる
build
node -e '
const fs = require("fs");
const c = JSON.parse(fs.readFileSync(".cloudflare/output/v1/workers/default/worker.config.json", "utf8"));
const names = [c.name, c.env.DB.name, c.env.BUCKET.name];
if (!names.every((n) => n.includes("-free-check"))) {
	console.error("検証用でない名前があります: " + names.join(", "));
	process.exit(1);
}
'

# D1 は毎回空にする（E2E は空の DB の初期セットアップから始まる）。消して作り直すと、直後の deploy が消した DB の ID を
# 引いて失敗することがあるので、DB と表は残して行を消す（外部キーの検査はまとめて最後に行われるので、順番は問わない）
[ -n "$(db_id)" ] || cf d1 create --name "$DB_NAME" --primary-location-hint apac >/dev/null
pnpm db:sync >/dev/null
node scripts/d1.ts migrate --remote --mode free-check >/dev/null
TABLES=$(node scripts/d1.ts sql --remote --mode free-check \
	"SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations'" |
	node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => console.log(JSON.parse(s).map((r) => r.name).join(" ")))')
SQL="PRAGMA defer_foreign_keys = on;"
for t in $TABLES; do SQL="$SQL DELETE FROM \"$t\";"; done
node scripts/d1.ts sql --remote --mode free-check "$SQL" >/dev/null
cf r2 buckets create --name "$BUCKET" >/dev/null 2>&1 || true

# 途中で止めた・失敗したときも Worker を残さない（E2E のアカウントのパスワードは公開されている）。--keep なら残す
KEEP_ARG="${1:-}"
TAIL=
cleanup() {
	[ -n "$TAIL" ] && kill "$TAIL" 2>/dev/null
	if [ "$KEEP_ARG" != "--keep" ]; then
		cf workers delete "$NAME" --force >/dev/null 2>&1 ||
			echo "Worker を消せませんでした。--delete で消してください" >&2
	fi
}
trap cleanup EXIT

# 無料プランのアカウントでは CPU の上限を設定できない（code 100328）。その場合は上限を外して出す（無料プランの 10ms がそのまま効く）
if ! cf deploy --prebuilt >"$OUT/deploy.log" 2>&1; then
	grep -q '100328' "$OUT/deploy.log" || { cat "$OUT/deploy.log" >&2; exit 1; }
	echo '無料プランのアカウントなので、CPU の上限を付けずに出します（無料プランの 10ms がそのまま効きます）'
	FREE_CHECK_CPU_LIMIT=off build
	cf deploy --prebuilt >"$OUT/deploy.log" 2>&1 || { cat "$OUT/deploy.log" >&2; exit 1; }
fi
URL=$(grep -oE 'https://[a-z0-9.-]+\.workers\.dev' "$OUT/deploy.log" | head -1)
[ -n "$URL" ] || { echo "workers.dev の URL が分かりません（$OUT/deploy.log）" >&2; exit 1; }
SECRET=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
printf '%s' "$SECRET" | cf workers secrets update BETTER_AUTH_SECRET --worker "$NAME" --type secret_text >/dev/null
printf '%s' "$URL" | cf workers secrets update BETTER_AUTH_URL --worker "$NAME" --type secret_text >/dev/null
# シークレットの反映を待つ
for _ in $(seq 1 30); do
	curl -s -o /dev/null -w '%{http_code}' "$URL/setup" | grep -q 200 && break
	sleep 2
done

# cf observability tail は Workers Logs（サンプリングあり）から流すので、全リクエストの CPU 時間が出る wrangler tail を使う
pnpm exec wrangler tail "$NAME" --format json >"$OUT/tail.json" 2>"$OUT/tail.err" &
TAIL=$!
sleep 5

STATUS=0
E2E_BASE_URL="$URL" E2E_D1_ARGS="--remote --mode free-check" pnpm exec playwright test || STATUS=$?

sleep 10
kill $TAIL 2>/dev/null || true
node scripts/tail-cpu.ts "$OUT/tail.json" | tee "$OUT/summary.txt"
echo "E2E: $([ $STATUS = 0 ] && echo 成功 || echo "失敗（${STATUS}）")。Worker: $URL"
exit $STATUS
