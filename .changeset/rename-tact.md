---
"web": minor
---

名前を「Project Manager」から「Tact」に変えました。ブラウザのタブのタイトル、サイドバーとログイン画面のロゴの横の名前、プロジェクトを指定しない招待メールの件名と本文、Slack 連携をつないだときの最初の DM、ドキュメント、GitHub のリポジトリ（`izu12ki/tact`。旧 URL からは自動で転送されます）が新しい名前になります。

ロゴも、指揮棒（タクト）と振った軌跡をかたどったものに変えました。ブラウザのタブのアイコン、サイドバー、ログイン画面、ドキュメントで使います。

同梱の Skill の名前も `tact`（`skills/tact`）に変わりました。導入済みの場合は `npx skills add izu12ki/tact -g` で入れ直し、古い `project-manager` の Skill（Claude Code なら `~/.claude/skills/project-manager`）を消してください。環境変数 `PM_API_URL`・`PM_API_KEY` と API キーはそのまま使えます。

**更新の前に、Worker の名前を変えてください。** `apps/web/wrangler.jsonc` の Worker の名前を `project-manager` から `tact` に変えました。そのままデプロイすると、シークレットのない新しい Worker `tact` ができ、今の Worker は古いまま残ります。次のどちらかを先に行います。

- Worker の名前を `tact` に変える。`apps/web` で次を実行します。シークレット・データ・バージョンの履歴はそのまま引き継がれます。workers.dev の URL は `https://tact.<サブドメイン>.workers.dev` に変わり、旧 URL は使えなくなるので、workers.dev の URL で使っている場合はシークレット `BETTER_AUTH_URL` も新しい URL にします（カスタムドメインの場合はそのまま）。

  ```bash
  curl -X PATCH "https://api.cloudflare.com/client/v4/accounts/<アカウント ID>/workers/workers/project-manager" \
    -H "Authorization: Bearer $(pnpm exec wrangler auth token --json | jq -r .token)" \
    -H "Content-Type: application/json" --data '{"name":"tact"}'
  pnpm exec wrangler secret put BETTER_AUTH_URL   # https://tact.<サブドメイン>.workers.dev
  ```

- 今の名前のまま使う場合は、`apps/web/wrangler.jsonc` の `name` を `project-manager` に戻してからデプロイします。

D1・R2 の名前と Webhook のヘッダー（`User-Agent: project-manager-webhook`、`X-PM-*`）は変えていません。
