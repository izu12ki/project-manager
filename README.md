# Project Manager

受託開発会社と顧客（ゲスト）が課題を共有するための、セルフホスト型プロジェクト管理ツールです。Cloudflare Workers と D1 で動きます。

- 課題管理（番号・ステータス・種別・優先度・複数の担当者・開始日と期限・予定と実績の時間・カテゴリー・マイルストーン・1 階層のサブタスク・カスタム属性）、絞り込み（複数選択・登録者・期限日）と編集履歴
- 課題一覧のまとめて操作（条件に一致する 500 件までのステータス・担当者・マイルストーンなどをまとめて変え、同じコメントを付ける）
- 課題一覧の CSV 出力（Backlog の課題 CSV と同じ列。管理者・メンバー）
- カンバンとタイムライン（ガントチャート。バーのドラッグで日程を変更）
- 見たまま編集できる Markdown エディタ（表、ファイルの貼り付け、`@` メンション、課題キー `PROJ-12` の自動リンク）と添付ファイル
- コメントへの絵文字リアクション（カスタム絵文字も登録できる）
- 担当の割り当て・ステータスの変更・コメント・メンションの通知（アプリ内と Slack の DM。担当の割り当てとメンションはメールでも）
- 顧客をゲストとして招待し、参加プロジェクトだけを見せる。見せるだけの相手は閲覧者として招待できる（起票・編集・コメント不可）
- REST API と AI エージェント用の Skill
- プロジェクトごとの Webhook（課題の起票・更新・コメント・削除を JSON で送る。署名付き）

**利用には Cloudflare アカウントが必要です。Workers の無料プランで動きます。** 手順は[ドキュメント](https://project-manager-docs.hirano-i.workers.dev)（ソースは `apps/docs`）を参照してください。

![課題一覧からカンバン、タイムラインへ切り替え、タイムラインを週の表示にする様子](apps/docs/public/screens/overview.gif)

## デモ

[https://project-manager.hirano-i.workers.dev](https://project-manager.hirano-i.workers.dev) で実際の画面を見られます。プロジェクト、メンバー、課題はすべて架空のものです。

- メールアドレス: `demo@example.com`
- パスワード: `pm-demo-2026`

> [!NOTE]
> デモのアカウントは閲覧専用（閲覧者ロール）です。課題の起票・編集、ステータスの変更、コメントとリアクション、ファイルの添付、カンバンやタイムラインのドラッグはできません。これらの操作は、下の画面イメージを参照してください（説明は[ドキュメントのデモのページ](https://project-manager-docs.hirano-i.workers.dev/guides/demo/)にあります）。

<details>
<summary>デモでは試せない操作の画面イメージ</summary>

**課題の起票**（顧客のゲストも起票できます）

![新規課題から種別をバグにし、タイトルと本文、優先度、担当者を入れて起票する様子](apps/docs/public/screens/create-issue.gif)

**Markdown エディタ**（見たまま編集。`##` や `**` を打つとその場で見出しや太字になり、Markdown のソースでも編集できます）

![コメント欄に見出し・太字・箇条書き・コード・メンションを書き、Markdown のソース表示を切り替えてから投稿する様子](apps/docs/public/screens/editor.gif)

**カンバンでのステータス変更**

![カンバンでカードを「進行中」から「レビュー」の列へドラッグする様子](apps/docs/public/screens/board-drag.gif)

**タイムラインでの日程変更**

![タイムラインでバーの右端をドラッグして期限を 2 日延ばす様子](apps/docs/public/screens/timeline-drag.gif)

**コメント・メンション・リアクション**

![コメントに絵文字でリアクションし、メンション付きのコメントを投稿する様子](apps/docs/public/screens/comment-reaction.gif)

**ファイルの添付**

![コメント欄で画像を添付し、本文に画像が入ったコメントを投稿する様子](apps/docs/public/screens/attach-image.gif)

**子課題の追加**

![課題の詳細の「子課題を追加」から子課題を起票し、親課題の子課題の一覧に加わる様子](apps/docs/public/screens/add-subtask.gif)

</details>

## 開発

```bash
mise install && pnpm install
pnpm docs:dev   # ドキュメント
pnpm dev        # アプリ（事前に apps/web で .dev.vars の用意と pnpm db:migrate:local が必要）
```

Issue や Pull Request の送り方は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。脆弱性は公開の Issue にせず、[SECURITY.md](SECURITY.md) の手順で報告してください。

## 外部 API と AI エージェント

REST API（`/api/v1`）で、課題の一括起票やスケジュール作成、一括修正、コメントの取得と投稿ができます。AI エージェント用の Skill も同梱しています。[Agent Skills](https://agentskills.io) の形式なので、Claude Code、Codex、Cursor、Gemini CLI、GitHub Copilot など、この形式に対応したエージェントで使えます。エンドポイントと項目は [`skills/project-manager/reference.md`](skills/project-manager/reference.md) を参照してください。

1. API キーを発行します。アカウント設定の「API キー」カードで作成します（閲覧者以外の誰でも作れます。キーは作成した人の権限の範囲で動きます）。平文は発行直後に一度しか表示されません。
2. Skill を導入します。導入先のエージェントは対話で選びます（`-a codex` のように指定もできます）。

   ```bash
   npx skills add izu12ki/project-manager -g
   ```

   手で入れる場合は、`skills/project-manager` をエージェントの Skill ディレクトリにコピーします（Claude Code は `~/.claude/skills/`、Codex は `~/.agents/skills/`）。

3. 環境変数を設定します。

   ```bash
   export PM_API_URL="https://<デプロイした URL>"
   export PM_API_KEY="pm_..."
   ```

エージェントに「このスケジュールをプロジェクトに登録して」のように頼むと、Skill が一覧の確認を取ったうえで一括起票します。Skill に対応していないエージェントでは、`skills/project-manager/SKILL.md` を読んでから作業するよう頼みます。

## ライセンス

MIT
