# ReviewDeck

AIによる開発成果を、人間がスマートフォン（モバイルPWA）から **Tinder 風スワイプ** で高速確認するための、プロジェクト非依存のビジュアルレビュー＆承認ツール。

## 特長

- **Tinder 風スマホ体験（レスポンシブ対応）**：カードスタック、ドラッグ時の傾き＋`LIKE` / `NOPE` / `あとで` スタンプ、修正前後比較スライダー、iOS Safari 206 Range 対応の動画再生。
- **コメント付き LIKE / BAD ＋ お手本指定**：コメントなし即スワイプに加え、メモを書いてから `LIKE`（`★ 他もこの感じに揃えて` 指定可）または `BAD` してAIへ渡せる。
- **使い捨て軽量設計**：スクショ・動画は「確定してAIへ返す」または新版置換の瞬間に自動削除。端的な結論テキストとバージョン照合情報だけを残すため重くならない。
- **厳密なバージョン整合性**：すべての承認は不変の `revision`（commit SHA 等）に紐づき、古い版の承認が新版へ誤適用されない。
- **平易な日本語カードの仕組み化**：同梱スキル `skills/reviewdeck/SKILL.md` と CLI リント警告により、専門用語やファイルパスを避けたわかりやすいカード登録を促す。
- **ゼロトークン自動連携＆単体利用**：`reviewdeck check` は未処理結果がない間 `exit 1` で即終了するため、Orca Automations（`--precheck`）や cron で LLM トークン消費ゼロの待機が可能。単体利用にも対応。
- **Windows / Linux 完全可搬**：Node.js 24 標準内蔵 `node:sqlite` による単一プロセス＋1データフォルダ構成。

## 動作要件

- Node.js 24 以上
- （スマホから非公開アクセスする場合）Tailscale などのプライベートネットワーク

## クイックスタート

```bash
git clone https://github.com/OMrice8383/reviewdeck.git
cd reviewdeck
npm install
npm run build

# サーバー起動（既定ポート 4321・データ ./data）
node dist/cli/index.js serve

# 任意：CLI をグローバルリンクして `reviewdeck` コマンドで呼ぶ
npm link
```

スマホから HTTPS PWA として開く場合（Tailscale 利用時）：

```bash
tailscale serve --bg 4321
tailscale serve status
```

### 接続先の切替（複数サーバー／PC対応）

```bash
reviewdeck host add main-server http://<server-host>:4321
reviewdeck host add local-pc    http://<pc-host>:4321
reviewdeck host use main-server
```

### AIからの基本コマンド

```bash
# カード登録（単体 or --manifest）
reviewdeck push \
  --project my-app --pr 42 --assignee pm \
  --item login-btn --revision "$(git rev-parse --short HEAD)" \
  --title "ログインボタンの余白調整" \
  --summary "ボタン文字が折り返されないように整えました。スマホで右端が切れていないか見てください。" \
  --before ./before.png --after ./after.png \
  --preview-url "http://<dev-host>:3000/login"

# ゼロトークン監視（Orca --precheck / cron 対応）
reviewdeck check --project my-app --assignee pm

# 結果をロック取得（FIFO 1バッチ）
reviewdeck export --project my-app --assignee pm --claim

# 修正＆新版登録後に完了通知
reviewdeck ack --batch <batch_id>

# バージョン承認ゲート検証
reviewdeck verify --project my-app --pr 42 --revision "$(git rev-parse --short HEAD)"
```

## ドキュメント

- **人間向けビジュアル取扱説明書（HTML）**：`docs/manual.html`（ブラウザでそのまま開けます）
- **AIエージェント向け組み込みガイド**：`docs/ai-integration.md`
- **AIエージェント用スキル**：`skills/reviewdeck/SKILL.md`
- **Linux / Windows 常駐・移行ガイド**：`docs/ops/windows-startup.md`, `docs/ops/reviewdeck.service`

## ライセンス

[MIT License](./LICENSE)
