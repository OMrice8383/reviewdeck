# ReviewDeck 開発環境組み込みガイド（AIエージェント向け）

このドキュメントは、任意のソフトウェア開発プロジェクトへ **ReviewDeck**（スマホ向け目視レビュー・承認ツール）を組み込み、AIエージェントの実装・修正・完了フローと連携させるための仕様書です。

---

## 1. ReviewDeck の役割と責務分担

- **ReviewDeck が担うこと**：確認カードの受付、人間のスマホによる承認（LIKE）／差し戻し（BAD）の収集、バージョン整合性管理、AI向け構造化JSONの返却。
- **エージェント／既存ツールが担うこと**：スクリーンショット撮影・動画録画（ブラウザ操作ツール・Playwright 等）、コード修正、テスト、Git/GitHub 操作、定期実行（Orca Automations / cron 等）。
- **使い捨てメディア仕様**：スクショ・動画は人間が確定または新版登録した時点で ReviewDeck 側から自動削除され、結論テキストとバージョン記録のみ残ります。

---

## 2. 事前確認と接続設定

### サーバー・CLI の確認

```bash
# ReviewDeck サーバー稼働確認
curl -fsS "${REVIEWDECK_URL:-http://127.0.0.1:4321}/api/v1/health"

# CLI 確認（npm link 済みなら reviewdeck、未リンクなら node <repo>/dist/cli/index.js）
reviewdeck --help
```

### 接続先の登録（複数サーバー切替対応）

```bash
reviewdeck host add main http://<reviewdeck-host>:4321
# 認証トークンが有効な場合
reviewdeck host add main http://<reviewdeck-host>:4321 --token "<REVIEWDECK_TOKEN>"
reviewdeck host use main
```

※ 環境変数 `REVIEWDECK_URL` / `REVIEWDECK_TOKEN` が設定されている場合はプロファイルより優先されます。

---

## 3. カード登録ルール（必須）

自動テストや静的解析で確認できる内容はカードにせず、**人間の目視・操作感覚が必要な単位**だけを小さなカードに分割して登録してください。

### 3.1 人間向けテキストの記述規約

- `title`（30文字以内目安）・`plain_summary`（1〜2文）・`checklist`（1〜3項目）は、**専門用語・ファイルパス・CSSプロパティ・変数名を含めない平易な日本語**で書く。
- 見た目や操作で「何が変わったか」「どこを見てほしいか」だけを端的に書く。
- リポジトリ名・PR番号・ブランチ・担当AIなどの技術情報は `--pr` / `--branch` / `--assignee` / `meta` に入れる。

| 良い例 | 悪い例 |
|---|---|
| `title`: `ログインボタンの余白調整`<br>`plain_summary`: `ボタン文字が2行に折り返されないよう整えました。スマホ幅で右端が切れていないか見てください。` | `title`: `LoginButton.tsx の white-space: nowrap 修正`<br>`plain_summary`: `src/components/LoginButton.tsx に flex-shrink-0 と padding-inline を適用` |

### 3.2 単体カード登録コマンド

```bash
reviewdeck push \
  --project "<project-slug>" \
  --pr 42 \
  --assignee "<pm-or-worker-id>" \
  --item "<stable-item-key>" \
  --revision "$(git rev-parse --short HEAD)" \
  --title "ログインボタンの余白調整" \
  --summary "ボタン文字が折り返されないよう整えました。スマホで右端が切れていないか見てください。" \
  --check "右端が画面からはみ出していないか" \
  --before ./before.png \
  --after ./after.png \
  --preview-url "http://<dev-host>:3000/login"
```

- 画像単体は `--image <path>`（複数指定可）、動画は `--video <path>`（MP4/WebM 推奨）、修正前後比較は `--before <path> --after <path>` を使用します。
- 許可メディア：PNG / JPEG / WebP / GIF（既定上限 20MB）、MP4 / WebM / MOV（既定上限 100MB）。SVG・HTML は拒否されます。
- `preview_url` および `meta.pr_url` / `meta.issue_url` は `http://` または `https://` のみ許可されます。

### 3.3 一括登録マニフェスト（`reviewdeck push --manifest ./cards.json`）

```json
{
  "cards": [
    {
      "project": "my-app",
      "item_key": "login-button-mobile",
      "revision": "a1b2c3d",
      "title": "ログインボタンの余白調整",
      "plain_summary": "スマホ幅で右端が切れないように幅を整えました。",
      "checklist": ["左右の余白が自然か"],
      "preview_url": "http://dev-host:3000/login",
      "meta": {
        "repo": "owner/my-app",
        "pr_number": 42,
        "branch": "feat/login-ui",
        "assignee": "pm-my-app"
      },
      "media": [
        { "kind": "compare", "before": "./before.png", "after": "./after.png", "label": "修正前後比較" }
      ]
    }
  ]
}
```

※ `media` 要素は `{ "kind": "image" | "video", "file": "./shot.png" }` または `{ "kind": "compare", "before": "...", "after": "..." }` で指定します（相対パスはマニフェスト基準で解決・自動アップロードされます）。

### 3.4 バージョン整合性と再提出（v2）のルール

- 同じ `(project, scope_key, item_key, revision)` の再送は冪等（重複作成しない）。強制作成時のみ `--force` を付ける。
- 差し戻し修正後の新版（v2）は、**必ず同じ `item_key` と新しい `revision`（新しい commit SHA）** で `push` する。
- 新版登録と同時に旧版カードは自動で `superseded` になり、新カードには前回の指摘結論が自動で引き継がれる。

---

## 4. レビュー結果の取得・処理・完了プロトコル

### 4.1 ゼロトークン待機（`check`）

```bash
reviewdeck check --project "<project>" [--pr <n>] [--assignee "<id>"] [--only-rejected]
```

- 確定済み未取得バッチ（`ready`）が1件以上あるとき終了コード `0`、0件のとき `1` を返す。
- 既定では**全件承認バッチでも `0` を返す**（タスク完了・PR報告を自動化するため）。差し戻しがあるときだけ起動したい場合は `--only-rejected` を付ける。

### 4.2 ロック取得（`export --claim`）

```bash
reviewdeck export --project "<project>" [--assignee "<id>"] --claim
```

最も古い未取得バッチを1件（FIFO）ロックして、以下のコンパクトJSONを返します（全件一括は `--all`、読み取り専用閲覧は `--claim` なし）：

```json
{
  "schema_version": 1,
  "batch_id": "01J...XYZ",
  "project": "my-app",
  "scope_key": "pr:42",
  "meta": { "repo": "owner/my-app", "pr_number": 42, "branch": "feat/login-ui", "assignee": "pm-my-app" },
  "summary": { "approved": 3, "rejected": 1, "remaining_unreviewed": 0 },
  "rejected_items": [
    {
      "card_id": "01J...001",
      "item_key": "login-button-mobile",
      "version_num": 1,
      "revision": "a1b2c3d",
      "title": "ログインボタンの余白調整",
      "severity": "must_fix",
      "reasons": ["layout", "mobile"],
      "comment": "右端が少し切れてる。余白を広げて1行に収めてほしい"
    }
  ],
  "approved_items": [
    {
      "item_key": "home-card-tone",
      "version_num": 1,
      "revision": "a1b2c3d",
      "use_as_reference": true,
      "comment": "この余白とボタンの丸みがちょうどいい。他もこれに揃えて"
    },
    {
      "item_key": "header-logo",
      "version_num": 1,
      "revision": "a1b2c3d"
    }
  ]
}
```

### 4.3 結果に応じたエージェントの行動

1. **`rejected_items` がある場合**：すべての差し戻し項目を修正・検証し、新しい commit SHA と同じ `item_key` で v2 カードを `reviewdeck push` する。
2. **`approved_items` に `use_as_reference: true` または `comment` がある場合**：承認された当該画面の実装・スタイルをお手本として参照し、指示された他画面へ横展開・反映する（変更した画面は新カードとして `push` する）。
3. **差し戻しも追加指示もなく、`summary.remaining_unreviewed === 0` の場合**：`reviewdeck verify` を確認したうえで PR へのサマリー記録・タスク完了処理へ進む。
4. **明示的完了通知（`ack`）**：すべての修正・新版 `push`・後処理が終わってから実行する。途中で中断・失敗した場合は `release` でロックを戻す。

```bash
reviewdeck ack --batch "<batch_id>"
# 同じ作業を再試行できる場合
reviewdeck release --batch "<batch_id>"
# 判断が必要な場合。質問文に LIKE と BAD の意味を書く
reviewdeck release --batch "<batch_id>" --wait-question "端末の日報を直接表示しますか？ LIKE で直接表示、BAD で希望の表示をコメントしてください。"
# 別の Issue の完了を待つ場合
reviewdeck release --batch "<batch_id>" --wait-issue "owner/repo#123"
```

待機中のバッチは自動取得の対象外です。質問への回答を送信すると、元バッチの `clarification_answer` に回答が入り、再取得できます。Issue 待ちは Orchard Native が GitHub でクローズを確認すると解除します。待ち先付きの `release` は再試行回数に含みません。

#### 旧方式の確認カードに独立した回答バッチがある場合

1. 作業中の回答と元バッチを各々 `reviewdeck export --batch "<id>"` で読み取る（`--claim` なし）。各結果の `batches` に指定 ID が1件だけあることを確認する。終了コード0や空の項目配列は承認の証拠ではない。
2. 回答が自分の取得した単一の確認カードのものであり、`meta.kind = reviewdeck_clarification`、`meta.source_batch_id`、project、質問内容と回答が一致することを確認する。回答の LIKE / BAD は質問への返事であり、修正版への承認ではない。
3. 元が `cancelled` なら **そのまま残し、ack しない**。元の `cancelled_card_ids` 全件を `GET /api/v1/cards/:id` と当時の作業記録で照合し、各元項目について同じ project / scope / item_key の最新カードまで `supersedes_card_id` をたどれること、対象の修正版の `meta.reply_to_card_id` が質問カードを指すことを確認する。元が部分差し替えでまだ ready / claimed の場合はこの例外を使わず、残項目を個別に処理する。
4. 回答・元の指摘・追加コメントへの対応とテストを確認する。修正版の revision と対象 HEAD が一致し、元の対象範囲で `reviewdeck verify --project "<project>" --scope "<元scope>" --revision "<HEAD>" --strict-revision` が成功し、対象項目が実在して公開承認済みであることを確認する。**ここまで確認できた場合のみ**、自分が claim した **回答 ID だけ** に `reviewdeck ack --batch "<回答ID>"` を実行する。修正版の承認バッチは別作業として残す。

古いサーバーで status / 元カード ID が出ない、関連が不明、別 worker が取得中、未承認・未対応が残る場合は ack せず記録・引き継ぐ。409 や通信エラーを成功に読み替えない。この手順は通常の `--wait-question`（元の `clarification_answer` に回答が入る方式）には適用しない。

### 4.4 マージ前の承認ゲート検証（`verify`）

```bash
reviewdeck verify --project "<project>" --pr 42 --revision "$(git rev-parse --short HEAD)"
# 全カードが HEAD と完全一致の revision で承認済みであることを要求する場合：
reviewdeck verify --project "<project>" --pr 42 --revision "$(git rev-parse --short HEAD)" --strict-revision
```

- 未確認（`pending` / `deferred`）・未確定（`staged`）・差し戻し（`rejected`）が1件でも残っていれば終了コード `1` になる。
- 出力JSONは `approved_at_target_revision` と `approved_on_prior_revision` を分けて返すため、過去コミット承認の誤適用を防げる。

---

## 5. Orca 環境への組み込みテンプレート（任意）

### 5.1 ゼロトークン自動ピックアップ（PM窓口構成）

```bash
orca automations create \
  --name "ReviewDeck pickup (<project>)" \
  --trigger "*/5 * * * *" \
  --precheck "reviewdeck check --project <project> --assignee pm-<project>" \
  --provider pi \
  --repo name:<project> \
  --prompt "reviewdeck export --project <project> --assignee pm-<project> --claim を実行してください。全件承認かつ追加指示なし（remaining_unreviewed=0）なら reviewdeck verify を確認して完了処理と reviewdeck ack を行ってください。差し戻し、または approved_items に use_as_reference / comment がある場合は修正・統一を進め（設計判断が必要な難題のみ上位エージェントへ相談）、新版カードを平易な日本語で reviewdeck push した後に reviewdeck ack してください。"
```

### 5.2 停滞バッチの監査検知

```bash
# 既定60分以上 claimed のままのバッチがあれば exit 0 で一覧出力
reviewdeck status --stale-claims --stale-minutes 60
```

### 5.3 スキルの配布

ReviewDeck リポジトリの `skills/reviewdeck/SKILL.md` を対象プロジェクトや各エージェントのスキルディレクトリへ配置すると、上記規約を毎回プロンプトに書かずに運用できます。

---

## 6. HTTP API 直接利用リファレンス（CLI を使わない環境向け）

トークン認証有効時は `Authorization: Bearer <REVIEWDECK_TOKEN>` を付与します（`/api/v1/health` と `/media/:hash` は不要）。

| Method | Path | 用途 |
|---|---|---|
| `GET` | `/api/v1/health` | 稼働確認・ホスト名・定型理由コード一覧 |
| `POST` | `/api/v1/media` | `multipart/form-data`（フィールド名 `file`）で画像/動画をアップロードし `hash` を取得 |
| `POST` | `/api/v1/cards` | カード単体または `{ cards: [...], force?: boolean }` を登録 |
| `GET` | `/api/v1/cards` | カード一覧（`project`, `scope_key`, `status`, `pr`, `assignee`） |
| `GET` | `/api/v1/batches/ready` | 未取得 `ready` バッチ要約（`project`, `scope_key`, `pr`, `assignee`, `only_rejected=true`） |
| `POST` | `/api/v1/batches/claim` | FIFO 1バッチを `claimed` にして結果JSONを返す（`all: true` で一括） |
| `GET` | `/api/v1/batches` | 読み取り専用エクスポート（`include_staged=true`, `batch_id`, `status`） |
| `POST` | `/api/v1/batches/:batchId/ack` | バッチ完了通知 |
| `POST` | `/api/v1/batches/:batchId/release` | `claimed` ロック解除 |
| `GET` | `/api/v1/status` | `ready` / `claimed` 件数と `stale_claims` 一覧 |
| `GET` | `/api/v1/verify` | 承認ゲート検証（`project`, `scope_key` or `pr`, `revision`, `strict_revision=true`） |
| `POST` | `/api/v1/prune` | 完了済み古いテキスト記録の削除（`{ older_than_days: 7 }`） |
