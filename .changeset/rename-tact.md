---
"web": minor
---

名前を「Project Manager」から「Tact」に変えました。ブラウザのタブのタイトル、サイドバーとログイン画面のロゴの横の名前、プロジェクトを指定しない招待メールの件名と本文、Slack 連携をつないだときの最初の DM、ドキュメント、GitHub のリポジトリ（`izu12ki/tact`。旧 URL からは自動で転送されます）が新しい名前になります。

同梱の Skill の名前も `tact`（`skills/tact`）に変わりました。導入済みの場合は `npx skills add izu12ki/tact -g` で入れ直し、古い `project-manager` の Skill（Claude Code なら `~/.claude/skills/project-manager`）を消してください。環境変数 `PM_API_URL`・`PM_API_KEY` と API キーはそのまま使えます。

Worker・D1・R2 の名前（`apps/web/wrangler.jsonc`）と Webhook のヘッダー（`User-Agent: project-manager-webhook`、`X-PM-*`）は変えていないので、アップデートで追加の作業はありません。
