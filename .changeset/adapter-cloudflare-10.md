---
"web": minor
---

Worker の設定を `apps/web/wrangler.jsonc` から `apps/web/cloudflare.config.ts` に移し、マイグレーションとデプロイに Wrangler ではなく Cloudflare の CLI（`cf`）を使うようにしました（`@sveltejs/adapter-cloudflare` 10 への更新）。アプリの動きは変わりません。

更新するときは次の点に注意してください。

- `pnpm install` のあと、`apps/web` で `pnpm exec cf auth login` を一度実行してください（`cf` は Wrangler のログインを使いません）。手順は今までどおり `pnpm db:migrate:remote` → `pnpm deploy` です。
- `wrangler.jsonc` を書き換えていた場合（D1・R2 の名前、Worker の名前、独自ドメインのルートなど）は、同じ内容を `cloudflare.config.ts` に書き直してください。
- シークレットの登録は `pnpm exec cf workers secrets update <名前> --worker tact --type secret_text` になりました。登録済みのシークレットはそのまま使えます。
