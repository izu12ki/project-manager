---
title: Webhook
description: 課題の動きを外部の URL に JSON で送る
---

課題の起票・更新・コメント・削除を、指定した URL に JSON で送ります。Zapier・Make・n8n・Google Apps Script・自作のサーバーなどで受け取り、チャンネルへの投稿や表への記録に使えます。

## 設定する

プロジェクト設定の「Webhook」カードで作ります。設定できるのは管理者だけです（[権限](/reference/permissions/)）。

- **名前**: 一覧で見分けるための名前（50 文字まで）。
- **URL**: 送り先。`https://` で始まる URL だけ使えます（`http://` は手元の開発用に `localhost` と `127.0.0.1` だけ）。
- **送る出来事**: 起票・更新・コメント・削除から選びます（既定はすべて）。

1 つのプロジェクトに 5 本まで作れます。作った後は、名前・URL・送る出来事を変えられます。

「テスト送信」を押すと、`ping` をその場で送り、結果（成功なら HTTP のステータス、失敗ならその理由）を表示します。送信に失敗すると、一覧に最後の失敗の日時と内容が出ます。次に成功すると消えます。

## 送る出来事

| `event`               | いつ                                                                                | 選択                                                         | Backlog の種類           |
| --------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------ |
| `issue_created`       | 課題の起票（画面・API の 1 件ずつの起票）                                           | 起票                                                         | 1（課題の追加）          |
| `issue_updated`       | 課題の保存で何かが変わったとき、カンバンでステータスが変わったとき                  | 更新                                                         | 2（課題の更新）          |
| `issue_commented`     | コメントの投稿（画面・API）                                                         | コメント                                                     | 3（課題にコメント）      |
| `issue_deleted`       | 課題の削除                                                                          | 削除                                                         | 4（課題の削除）          |
| `issues_bulk_created` | 一括起票の API。1 回の呼び出しで 1 通                                               | 起票                                                         | なし                     |
| `issues_bulk_updated` | 一括更新の API（1 回の呼び出しで 1 通）、課題一覧のまとめて操作（25 件ごとに 1 通） | 更新（まとめて操作でコメントを付けたときは、更新かコメント） | 14（課題をまとめて更新） |
| `ping`                | テスト送信                                                                          | （常に送る）                                                 | なし                     |

次の操作では送りません。

- Backlog からの取り込み
- コメントの編集・削除
- 添付ファイルの追加・削除だけの操作
- カンバンの同じ列の中での並べ替え、何も変わらない保存
- 課題の削除に伴って、子課題の親が外れること
- ウォッチ、プロジェクト設定の変更

## 送る内容

`POST` で、本文は JSON（`Content-Type: application/json; charset=utf-8`）です。課題（`issue`）は REST API の課題の取得（`GET /api/v1/projects/{key}/issues/{number}`）と同じ形です。項目の意味は [`skills/project-manager/reference.md`](https://github.com/izu12ki/project-manager/blob/main/skills/project-manager/reference.md) を見てください。

課題の更新（`issue_updated`）の例:

```json
{
  "event": "issue_updated",
  "id": "019abc12-3456-7def-8901-23456789abcd",
  "createdAt": "2026-11-29T05:00:00.000Z",
  "project": {
    "key": "PROJ",
    "name": "顧客ポータル",
    "url": "https://.../projects/PROJ"
  },
  "actor": { "id": "u1", "name": "佐藤" },
  "issue": {
    "key": "PROJ-12",
    "number": 12,
    "title": "ログイン画面",
    "typeId": "t1",
    "status": "in_progress",
    "resolution": null,
    "priority": "high",
    "assignees": [{ "id": "u1", "name": "佐藤" }],
    "parentNumber": null,
    "startDate": "2026-11-01",
    "dueDate": "2026-11-10",
    "estimatedHours": 3,
    "actualHours": null,
    "categoryIds": [],
    "milestoneId": null,
    "url": "https://.../projects/PROJ/issues/12",
    "updatedAt": "2026-11-29T05:00:00.000Z",
    "description": "ログイン画面を作る"
  },
  "changes": [{ "field": "status", "from": "未着手", "to": "進行中" }]
}
```

- `id` は出来事ごとの ID です。同じ出来事を複数の Webhook に送るときは同じ値になります。受け取った側で、同じ出来事を 2 回処理しないために使えます。
- `actor` は操作した人です。
- `changes`（更新だけ）は、課題の変更履歴と同じものです。`field` は `title`・`description`・`type`・`status`・`resolution`・`priority`・`assignee`・`parent`・`category`・`milestone`・`startDate`・`dueDate`・`estimatedHours`・`actualHours` のどれかで、`from` と `to` は画面に出る名前（ステータス名・担当者名など。予定・実績時間は `2.5 時間` の形）です。本文（`description`）は変更の前後の全文です。
- 課題の削除（`issue_deleted`）でも、`issue` には削除した時点の内容が入ります。

コメント（`issue_commented`）では、`issue` に加えて `comment` が入ります。

```json
{
  "event": "issue_commented",
  "comment": {
    "id": "019abc12-...",
    "author": { "id": "u1", "name": "佐藤" },
    "body": "確認お願いします",
    "createdAt": "2026-11-29T05:00:00.000Z",
    "url": "https://.../projects/PROJ/issues/12#comment-019abc12-..."
  }
}
```

一括の API では、課題ごとではなく 1 回の呼び出しで 1 通にまとめます。本文が大きくなりすぎないよう、課題に `description` を入れず、`changes` の本文の項目は `from` と `to` を `null` にします（変わったことだけを伝えます。全文は API で取得してください）。

```json
{
  "event": "issues_bulk_updated",
  "items": [
    {
      "issue": { "key": "PROJ-12", "...": "..." },
      "changes": [
        { "field": "description", "from": null, "to": null },
        { "field": "dueDate", "from": "2026-11-10", "to": "2026-11-20" }
      ]
    }
  ]
}
```

課題一覧のまとめて操作でコメントを付けたときは、全課題に付けた同じコメントが `comment`（`author`・`body`・`createdAt`）に 1 回だけ入り、課題ごとのコメントの ID と URL が `items[].comment` に入ります。項目を変えずにコメントだけを付けた課題も `items` に入り、`changes` は空の配列です。この出来事は、「コメント」だけを選んだ Webhook にも送ります。

```json
{
  "event": "issues_bulk_updated",
  "comment": {
    "author": { "id": "...", "name": "山田" },
    "body": "v1.2 でリリースしました",
    "createdAt": "2026-11-30T05:00:00.000Z"
  },
  "items": [
    {
      "issue": { "key": "PROJ-12", "...": "..." },
      "changes": [{ "field": "status", "from": "処理中", "to": "完了" }],
      "comment": {
        "id": "...",
        "url": "https://.../projects/PROJ/issues/12#comment-..."
      }
    }
  ]
}
```

一括起票（`issues_bulk_created`）では、`items` の代わりに `issues`（課題の配列）が入ります。テスト送信（`ping`）には `project` と `actor` だけが入ります。

## ヘッダ

| ヘッダ               | 内容                                                                 |
| -------------------- | -------------------------------------------------------------------- |
| `X-PM-Event`         | 出来事（`issue_updated` など）                                       |
| `X-PM-Delivery`      | 本文の `id` と同じ                                                   |
| `X-PM-Signature-256` | `sha256=` に続けて、本文の HMAC-SHA256（鍵はシークレット）を 16 進で |
| `User-Agent`         | `project-manager-webhook`                                            |

## 署名を確かめる

Webhook ごとにシークレットがあります。プロジェクト設定の Webhook の「シークレット」で表示・コピーできます。漏れたときは「作り直す」で新しくしてください（受け口の設定も変える必要があります）。

受け口では、受け取った本文（JSON として解釈する前の文字列）をシークレットで HMAC-SHA256 し、`X-PM-Signature-256` と比べます。Node.js の例:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

/** rawBody: 受け取った本文の文字列そのもの */
function verify(rawBody, signature, secret) {
  const expected =
    "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}
```

### Google Apps Script で受け取る

Google Apps Script のウェブアプリ（`doPost`）はヘッダを読めないので、署名を確かめられません。代わりに、URL に自分で決めたトークンを付けて（`https://script.google.com/macros/s/.../exec?token=長いランダムな文字列`）、`doPost` で比べてください。

```js
function doPost(e) {
  const token = PropertiesService.getScriptProperties().getProperty("TOKEN");
  if (e.parameter.token !== token) return;
  const body = JSON.parse(e.postData.contents);
  // body.event・body.issue などを使う
}
```

## 送り方の決まり

- 送り先の応答を 10 秒待ちます。それを過ぎると失敗にします。
- HTTP のステータスが 200〜399 なら成功です。リダイレクト（3xx）の先へは送りません。Google Apps Script のウェブアプリは、受け取った後に 302 を返すためです。
- 失敗しても送り直しません。受け取れなかった出来事は、REST API で課題を取得して補ってください。
- 送るのは、操作の結果を画面に返した後です。送り先が遅くても、操作は遅くなりません。送信の失敗で操作が失敗することもありません。

## Workers の無料プランで使うとき

Workers の無料プランでは、1 回のリクエストで外部へ呼び出せる回数が 50 回までです。Webhook の送信は、Slack の DM・通知メールの送信と、この回数を分け合います。1 つの操作で Webhook を 5 本すべてに送り、同時に多くの人へ Slack の DM やメールを送ると、上限を超えた分は送られません。

Webhook を設定したプロジェクトでは、課題を書き込むたびに、操作の結果を返した後で Webhook の設定（5 本まで）と課題を読み直します（[Workers のプランと上限](/guides/workers-plan/)）。
