---
title: アップデート
description: 新しいバージョンへ更新する手順
---

新しいバージョンは [GitHub Releases](https://github.com/izu12ki/tact/releases) で公開しています。更新する前にリリースノートを読み、DB マイグレーションや新しいリソースの作成など、必要な作業がないか確認してください。

最新のリリースタグを取得し、マイグレーションを実行してからデプロイします。マイグレーションとデプロイには Cloudflare の CLI（`cf`）を使います。ログインしていなければ、先に `apps/web` で `pnpm exec cf auth login` を実行してください。

```bash
git fetch --tags
git checkout "$(git tag --list 'web@*' --sort=-version:refname | head -n 1)"
mise install
pnpm install
cd apps/web
pnpm db:migrate:remote
pnpm deploy
```

:::caution
マイグレーションは必ずデプロイの前に実行してください。新しいコードは新しい列を読むため、順番が逆になるとエラーになります。
:::

## 祝日の更新

タイムラインの祝日はアプリ内の規則から計算しています。祝日法の改正で祝日が追加・変更された場合は、その変更を含むバージョンへ更新してください。

:::note[開発者向け]
内閣府は毎年 2 月ごろ翌年の祝日を公開します。`apps/web` で `pnpm holidays:fetch` を実行して `src/lib/testdata/syukujitsu.csv` を更新し、`pnpm test:unit` で計算結果と一致することを確認してください。一致しない場合は `src/lib/holidays.ts` の `RULES` を直します。
:::
