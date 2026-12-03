# Project Manager API リファレンス

## 共通

- ベース URL: `$PM_API_URL/api/v1`
- 認証: `Authorization: Bearer <API キー>`。API キーは閲覧者以外の各自がアカウント設定の「API キー」カードで発行でき（1 人 10 本まで）、`pm_` で始まる。Cookie のセッションでは呼べない。
- 権限: キーは持ち主として、画面と同じ権限の範囲で動く。管理者以外は参加しているプロジェクトだけが見え、ほかは 404。画面でその人ができない操作は、API でもできない（403）。持ち主が無効化されるか閲覧者に変わると、その人のキーはすべて失効し、元に戻しても使えない。管理者が「管理 → 設定」で API キーを使えるロールを絞ると、外れたロールの人のキーはすべての呼び出しで 403（「管理者が API キーの利用を限っています」）になる。キーは失効せず、設定が戻ればまた使える。
- 本文は JSON（`Content-Type: application/json`）。日付は `YYYY-MM-DD`、日時は ISO 8601。
- プロジェクトキーは英字で始まる 2〜25 文字の英大文字・数字・アンダースコア（例: `WEB_APP`）。
- プロジェクトキーは大文字小文字を区別せず、サーバーが大文字にそろえる。課題は `PROJ-12` の形で表し、パスでは `/projects/PROJ/issues/12` のように番号で指定する。
- 応答の人は `{ "id": "...", "name": "..." }` だけで、メールアドレスは含まれない。
- 変更履歴、通知、報告者は、API キーの持ち主として記録される。
- `PATCH` は送った項目だけを変える。`null` はその項目を空にする。項目を省くと変更しない。

## レート制限

1 人あたり 1 分に 120 リクエスト（同じ人のキーはまとめて数える）。超えると 429（`rate_limited`）を返す。

## エラー

```json
{
  "error": {
    "code": "validation",
    "message": "1 件の課題に入力エラーがあります。何も書き込んでいません",
    "fields": { "items.0.dueDate": ["開始日は期限日以前の日付にしてください"] }
  }
}
```

`fields` は入力エラーのときだけ付く。値は項目ごとの理由（日本語）の配列。

| HTTP | code           | 意味                                                            |
| ---- | -------------- | --------------------------------------------------------------- |
| 400  | `validation`   | 入力が不正。JSON の形式エラーも含む                             |
| 401  | `unauthorized` | API キーが無い、無効、または失効している                        |
| 403  | `forbidden`    | 権限がない（管理者が API キーを使えるロールを絞っている場合も） |
| 404  | `not_found`    | プロジェクトや課題が見つからない（見えないプロジェクトも同じ）  |
| 409  | `conflict`     | 競合                                                            |
| 429  | `rate_limited` | レート制限                                                      |
| 500  | `internal`     | サーバーエラー（詳細は返さない）                                |

## GET /me

接続確認。キーの持ち主を返す。

```bash
curl -sS "$PM_API_URL/api/v1/me" -H "Authorization: Bearer $PM_API_KEY"
```

```json
{ "id": "u1", "name": "佐藤", "role": "admin" }
```

## GET /projects

見えるプロジェクトの一覧（管理者はすべて、それ以外は参加しているもの）。

```json
{
  "projects": [
    {
      "key": "PROJ",
      "name": "サンプル",
      "archived": false,
      "url": "https://.../projects/PROJ"
    }
  ]
}
```

## GET /projects/{key}

プロジェクト詳細。起票・更新で指定する ID とステータスのキーはここで取る。

```json
{
  "key": "PROJ",
  "name": "サンプル",
  "archived": false,
  "url": "https://.../projects/PROJ",
  "description": "...",
  "timelineUrl": "https://.../projects/PROJ/timeline",
  "statuses": [{ "key": "todo", "name": "未対応" }],
  "types": [{ "id": "t1", "name": "タスク" }],
  "categories": [{ "id": "c1", "name": "設計" }],
  "milestones": [
    {
      "id": "m1",
      "name": "v1",
      "releaseDate": "2026-12-01",
      "completed": false
    }
  ],
  "members": [{ "id": "u1", "name": "佐藤" }],
  "customFields": [
    {
      "id": "f1",
      "name": "重要度",
      "type": "select",
      "description": "",
      "required": false,
      "issueTypeIds": [],
      "items": [{ "id": "i1", "name": "高" }]
    }
  ]
}
```

- `customFields` はカスタム属性の定義（設定の順）。`type` は `text` / `textarea` / `number` / `date` / `select` / `multiSelect` / `checkbox` / `radio`。`items` は選択肢を持つ形式だけ入る。`issueTypeIds` が `[]` ならすべての課題に出る。それ以外はその種別の課題だけに出る。
- `milestones[].releaseDate` は `null` になりうる。`completed: true` のマイルストーンは新しく割り当てられない。
- `members` は担当者に指定できる人。

## GET /projects/{key}/issues

課題の一覧（番号の新しい順。削除済みは含まない）。

`status`・`assigneeId`・`typeId`・`categoryId`・`milestoneId`・`priority`・`reporterId` は、同じ名前を繰り返すと複数指定になる（例 `assigneeId=u1&assigneeId=u2`）。同じ項目の中は「どれかに当たる」、項目どうしは「すべてに当たる」。1 つの項目に指定できるのは 100 個まで。

| クエリ        | 意味                                                                                                                                              |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`      | ステータスのキー（`todo` など）。`open` で完了以外。省略するとすべて                                                                              |
| `assigneeId`  | 担当者の ID（その人が担当者に含まれる課題）。`none` で未担当                                                                                      |
| `typeId`      | 課題種別の ID。`none` で未設定                                                                                                                    |
| `categoryId`  | カテゴリーの ID（そのカテゴリーが付いている課題）。`none` でカテゴリーなし                                                                        |
| `milestoneId` | マイルストーンの ID。`none` で未設定                                                                                                              |
| `priority`    | 優先度（`none`・`low`・`medium`・`high`・`urgent`）                                                                                               |
| `reporterId`  | 登録者（課題を起票した人）の ID                                                                                                                   |
| `due`         | 期限日。下の表の値のどれか 1 つ                                                                                                                   |
| `dueFrom`     | 期限日がこの日以降（`YYYY-MM-DD`）。`due=range` と同じ扱いで、`due` を省略してよい                                                                |
| `dueTo`       | 期限日がこの日以前（`YYYY-MM-DD`）。`dueFrom` と同じ                                                                                              |
| `q`           | タイトル・本文・コメントの部分一致。`PROJ-12`、`#12`、`12` は番号の一致としても扱う。Backlog から取り込んだ課題は元のキー（`OLD-12`）でも一致する |
| `limit`       | 1〜500。既定 100                                                                                                                                  |
| `offset`      | 0 以上。既定 0                                                                                                                                    |

`due` の値（「今日」は日本時間）:

| 値        | 当たる課題                                                       |
| --------- | ---------------------------------------------------------------- |
| `overdue` | 期限切れ。完了以外で、期限日が今日以前（今日が期限のものを含む） |
| `week`    | 期限日が今週（月曜〜日曜）。ステータスは問わない                 |
| `month`   | 期限日が今月。ステータスは問わない                               |
| `range`   | 期限日が `dueFrom`〜`dueTo`（片方だけでもよい）                  |
| `none`    | 期限日なし                                                       |

次のときは 400: `limit`・`offset` が範囲外、`priority`・`due` が上の値以外、`dueFrom`・`dueTo` が実在する `YYYY-MM-DD` でない、`due` が `range` 以外なのに `dueFrom`・`dueTo` がある、1 つの項目に 100 個を超えて指定した。値が空のクエリ（`priority=` など）は、指定しなかったのと同じに扱う。

```json
{
  "items": [
    {
      "key": "PROJ-12",
      "number": 12,
      "title": "ログイン画面",
      "typeId": "t1",
      "status": "todo",
      "resolution": null,
      "priority": "none",
      "assignees": [{ "id": "u1", "name": "佐藤" }],
      "parentNumber": null,
      "startDate": "2026-11-01",
      "dueDate": "2026-11-10",
      "estimatedHours": 3,
      "actualHours": null,
      "categoryIds": [],
      "milestoneId": null,
      "customFields": { "f1": "i1" },
      "url": "https://.../projects/PROJ/issues/12",
      "updatedAt": "2026-10-25T01:23:45.000Z"
    }
  ],
  "total": 1,
  "limit": 100,
  "offset": 0
}
```

`total` は絞り込み後の全件数。一覧の要素には `description` を含めない。

## GET /projects/{key}/issues/{number}

課題詳細。一覧の要素と同じ項目に、`description`（Markdown）が加わる。削除された課題は 404。

## POST /projects/{key}/issues

1 件起票する。成功すると 201 で、作成した課題（詳細と同じ形）を返す。

```bash
curl -sS -X POST "$PM_API_URL/api/v1/projects/PROJ/issues" \
  -H "Authorization: Bearer $PM_API_KEY" -H "Content-Type: application/json" \
  -d '{"title":"ログイン画面","startDate":"2026-11-01","dueDate":"2026-11-10","assigneeIds":["u1"]}'
```

## PATCH /projects/{key}/issues/{number}

1 件更新する。送った項目だけを変え、更新後の課題（詳細と同じ形）を 200 で返す。

```bash
curl -sS -X PATCH "$PM_API_URL/api/v1/projects/PROJ/issues/12" \
  -H "Authorization: Bearer $PM_API_KEY" -H "Content-Type: application/json" \
  -d '{"dueDate":"2026-11-20","assigneeIds":null}'
```

## GET /projects/{key}/issues/{number}/comments

課題のコメントを古い順に返す。`limit`（1〜500、既定 100）と `offset` で区切れる。削除された課題は 404。

```json
{
  "items": [
    {
      "id": "0193...",
      "author": { "id": "u1", "name": "山田" },
      "body": "確認しました",
      "createdAt": "2026-11-24T03:00:00.000Z",
      "updatedAt": "2026-11-24T03:00:00.000Z",
      "url": "https://pm.example.com/projects/PROJ/issues/12#comment-0193...",
      "reactions": [
        { "emoji": "👍", "users": [{ "id": "u2", "name": "佐藤" }] }
      ]
    }
  ],
  "total": 1,
  "limit": 100,
  "offset": 0
}
```

## POST /projects/{key}/issues/{number}/comments

コメントを 1 件投稿する。送れる項目は `body`（Markdown、20,000 文字まで）だけで、投稿者は API キーの持ち主になる。成功すると 201 で、作成したコメント（一覧の要素と同じ形）を返す。削除された課題とアーカイブしたプロジェクトには投稿できない（409）。

画面から投稿したときと同じく、起票者・担当者・それまでにコメントした人に通知が届く。本文に `@[名前](user:ユーザー ID)` と書くと、その人へのメンションになる（ID は `GET /projects/{key}` の `members`）。

```bash
curl -sS -X POST "$PM_API_URL/api/v1/projects/PROJ/issues/12/comments" \
  -H "Authorization: Bearer $PM_API_KEY" -H "Content-Type: application/json" \
  -d '{"body":"期限を 11/20 に延ばしました"}'
```

## POST /projects/{key}/issues/bulk

一括起票。リクエストは `{ "items": [ <起票の項目>, ... ] }`。

```json
{
  "items": [
    { "title": "設計", "startDate": "2026-11-01", "dueDate": "2026-11-05" },
    {
      "title": "実装",
      "startDate": "2026-11-06",
      "dueDate": "2026-11-20",
      "assigneeIds": ["u1"]
    }
  ]
}
```

応答は 201 で、作られた課題の番号を `items` の順に返す。

```json
{ "numbers": [13, 14] }
```

## PATCH /projects/{key}/issues/bulk

一括更新。各要素に `number`（1 以上の整数）と変更する項目を入れる。

```json
{
  "items": [
    { "number": 13, "dueDate": "2026-11-08" },
    { "number": 14, "status": "in_progress" }
  ]
}
```

応答は 200 で `{ "numbers": [13, 14] }`（指定した順）。値が変わらない要素があっても、番号は返る。

### 一括の共通ルール

- 1 回あたり 1 件以上 100 件まで。配列でない、空、101 件以上は 400。
- 全件成功か全件失敗のどちらか。1 件でも不正なら何も書かずに 400 を返す。
- 入力エラーの `fields` のキーは `items.<index>.<項目名>`（index は 0 始まり）。項目に結び付かないエラーは `items.<index>`。
- 一括更新で `number` が不正、課題が無い、削除済み、同じ番号が複数回、の場合は `items.<index>.number` に出る。
- `?dryRun=true` を付けると検証だけ行い、何も書かずに `{ "numbers": [] }` を 200 で返す（一括起票も 200）。検証で落ちるときは通常どおり 400。`dryRun` に指定できるのは未指定・`true`・`false` だけ。`1` や `TRUE` など他の値は、誤って書き込まないよう 400（`fields.dryRun`）にする。
- 本文のトップレベルのキーは `items` だけ。ほかのキーは 400（`fields` のキーはそのキー名）。
- 通知は、一括では課題ごとではなく、受け取る人ごとの「まとめ通知」1 件になる（リクエストごと）。担当者に設定された、メンションされた、それ以外の更新、のうち最も優先度の高い理由が文面になる。
- アーカイブ済みのプロジェクトへの書き込み（起票・更新・一括・コメント。dryRun も含む）は 409 `conflict`。

## 課題の項目

起票（POST）と更新（PATCH）で指定できる項目。リストにない項目は無視されず、400 になる（`fields` のキーは単発なら項目名、一括なら `items.<index>.<項目名>`、メッセージは `不明な項目です`）。一括更新の要素だけ、追加で `number` を指定する。

`resolution` は起票では指定できない（不明な項目として 400）。完了理由は、起票後の更新で付ける。

| 項目             | 型     | 起票                | 更新 | `null` の意味と補足                                                                                                                      |
| ---------------- | ------ | ------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `title`          | string | 必須                | 任意 | 空にできない。前後の空白は除く。200 文字以内                                                                                             |
| `description`    | string | 任意（既定 空）     | 任意 | Markdown。50,000 文字以内。`null` は空文字にする                                                                                         |
| `typeId`         | string | 任意                | 任意 | 課題種別の ID。`null` で未設定                                                                                                           |
| `status`         | string | 任意（既定 `todo`） | 任意 | ステータスのキー。プロジェクト詳細の `statuses[].key`                                                                                    |
| `resolution`     | string | 不可                | 任意 | 完了理由。`fixed` / `wont_fix` / `invalid` / `duplicate` / `cannot_reproduce`。`null` で空にする                                         |
| `priority`       | string | 任意（既定 `none`） | 任意 | `none` / `low` / `medium` / `high` / `urgent`。`null` は不可                                                                             |
| `assigneeIds`    | array  | 任意                | 任意 | 担当者のユーザー ID の配列（10 人まで、指定順に保存）。`members` に含まれる人だけ。`null` か `[]` で未担当。更新では配列全体を置き換える |
| `parentNumber`   | number | 任意                | 任意 | 親課題の番号。子課題は 1 階層まで（子課題や、子課題を持つ課題の親子付けは 400）。`null` で親子関係を外す                                 |
| `startDate`      | string | 任意                | 任意 | `YYYY-MM-DD`。`null` で空にする                                                                                                          |
| `dueDate`        | string | 任意                | 任意 | `YYYY-MM-DD`。`null` で空にする                                                                                                          |
| `estimatedHours` | number | 任意                | 任意 | 予定時間（時間）。0〜9999.99、小数 2 桁まで。`null` で未設定                                                                             |
| `actualHours`    | number | 任意                | 任意 | 実績時間（時間）。0〜9999.99、小数 2 桁まで。`null` で未設定                                                                             |
| `categoryIds`    | array  | 任意                | 任意 | カテゴリーの ID の配列。重複は 1 つにまとめる。`null` か `[]` でカテゴリーなし。更新では配列全体を置き換える                             |
| `milestoneId`    | string | 任意                | 任意 | マイルストーンの ID。完了済みは指定できない。`null` で未設定                                                                             |
| `customFields`   | object | 任意                | 任意 | 属性 ID → 値。形式ごとの値は下の表。`null`・空文字・`[]` で未設定。更新は送ったキーだけ変わる（送らない属性はそのまま）                  |

- `startDate` が `dueDate` より後なら 400（`開始日は期限日以前の日付にしてください`）。更新では、片方だけ送っても現在の値と合わせて検証する。
- `estimatedHours`・`actualHours` が範囲外・小数 3 桁以上なら 400（`時間は0〜9999.99の数で、小数は2桁までにしてください`）。
- 存在しない ID やキーは 400（例: `課題種別が見つかりません`、`ステータスが見つかりません`）。
- 一括更新の要素では、`number` 以外が変更する項目になる。
- 一括起票では、同じリクエストで起票する課題を `parentNumber` に指定できない（番号が未確定のため）。親を先に起票してから子を起票する。
- `customFields` の値は形式ごとに次のとおり。

  | 形式                         | 値                                      |
  | ---------------------------- | --------------------------------------- |
  | `text` / `textarea` / `date` | 文字列（日付は `YYYY-MM-DD`）           |
  | `number`                     | 数（整数 12 桁・小数 4 桁まで。負も可） |
  | `select` / `radio`           | 選択肢の ID                             |
  | `multiSelect` / `checkbox`   | 選択肢の ID の配列                      |

- `customFields` に知らない属性 ID・選択肢 ID、その課題の種別に出ない属性を送ると 400（`fields` のキーは `customFields.<属性 ID>`）。必須の属性は、起票で空にすると 400（`「<属性名>」を入力してください`）。更新でも、必須の属性を空にするときは 400。`customFields` 自体に `null` は送れない（オブジェクトだけ）。
- 応答の `customFields` は、その課題に出す属性の値だけ（値のない属性、消した属性・選択肢は入らない）。
- 応答の `assignees` は担当者の配列（未担当は `[]`）、`categoryIds` はカテゴリーの ID の配列（なしは `[]`）、`parentNumber` は親課題の番号（子課題でなければ `null`）。

## 画面の URL

応答の `url`（課題）、`timelineUrl`（タイムライン）をそのままユーザーに見せてよい。
