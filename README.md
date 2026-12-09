# ReviewDeck

> 📖 **日本語の説明はこのページの後半にあります** → [日本語版へジャンプ](#日本語版)

A project-agnostic, mobile-first **Tinder-style visual review and approval tool** for AI-driven development.

AI agents register small visual review cards (screenshots, videos, before/after comparisons, and live app links), and you swipe right to approve (`LIKE`) or left to request changes (`BAD`) from your phone over a private network (such as Tailscale). Structured, token-efficient JSON is returned to your AI agents for fast iteration.

## Key Features

- **Tinder-Style Mobile PWA (Responsive)**: Card stack with drag-to-tilt physics, `LIKE` / `NOPE` / `Later` stamps, interactive before/after split slider, and iOS Safari HTTP 206 Range video playback.
- **Commented `LIKE` / `BAD` + Reference Style Flag**: Swipe immediately without typing, or add a quick note (voice input friendly) before swiping. Toggle **"Use as reference"** on a `LIKE` card to ask AI to match other screens to the style you liked.
- **Disposable Media & Lightweight Footprint**: Screenshots and videos are automatically deleted as soon as you confirm/publish or push a newer revision, keeping only concise text conclusions and version records.
- **Strict Revision Integrity**: Every approval and rejection binds permanently to an immutable `revision` (e.g. Git commit SHA), preventing old approvals from silently applying to newer versions.
- **Plain-Language Card Guard**: Bundled agent skill (`skills/reviewdeck/SKILL.md`) and non-blocking CLI lint hints encourage concise, non-technical descriptions instead of raw file paths or CSS jargon.
- **Zero-Token Automation & Standalone Mode**: `reviewdeck check` exits `0` only when confirmed review results are waiting (`1` otherwise), enabling zero-LLM-token polling via Orca Automations (`--precheck`) or cron—while also working 100% standalone via manual JSON copy.
- **Cross-Platform Portability (Windows / Linux)**: Single Node.js 24 process with built-in `node:sqlite` and one portable `data/` directory.

## Requirements

- **Node.js 24+**
- *(Optional, recommended for private mobile access)* **Tailscale**

## Quick Start

```bash
git clone https://github.com/OMrice8383/reviewdeck.git
cd reviewdeck
npm install
npm run build

# Local access only: http://127.0.0.1:4321 (data: ./data)
node dist/cli/index.js serve --host 127.0.0.1

# Optional: link CLI globally as `reviewdeck`
npm link
```

The server listens on loopback by default. Keep it there. When API authentication is enabled, use HTTPS for phone access: the browser uses a secure, media-only cookie to load images and videos. For phone access, restrict the tailnet service to trusted reviewers before running:

```bash
tailscale serve --bg 4321
tailscale serve status
```

### Switching Hosts (Multiple Servers / PCs)

```bash
reviewdeck host add main-server http://<server-host>:4321
reviewdeck host add local-pc    http://<pc-host>:4321
reviewdeck host use main-server
```

### Core CLI Workflow for AI Agents

```bash
# 1. Push a review card (single flags or --manifest cards.json)
reviewdeck push \
  --project my-app --pr 42 --assignee pm \
  --item login-btn --revision "$(git rev-parse --short HEAD)" \
  --title "Adjust login button spacing" \
  --summary "Fixed button padding so the label fits on one line on mobile." \
  --before ./before.png --after ./after.png \
  --preview-url "http://<dev-host>:3000/login"

# 2. Zero-token check (exit 0 if ready batches exist, exit 1 otherwise)
reviewdeck check --project my-app --assignee pm

# 3. Claim and export compact JSON (FIFO 1 batch at a time)
reviewdeck export --project my-app --assignee pm --claim

# 4. Explicitly acknowledge after fixes & v2 pushes complete
reviewdeck ack --batch <batch_id>

# 5. Verify approval gate before merging
reviewdeck verify --project my-app --pr 42 --revision "$(git rev-parse --short HEAD)"
```

## Documentation

- **Visual User Manual (HTML, Japanese)**: `docs/manual.html` (self-contained; open directly in any browser)
- [Optional director handoff (Japanese)](docs/ops/director-handoff.md): For opted-in repositories, HTTP `202` means the director received the question, not that a review card was created. Visual reviews use the usual workflow.
- **AI Agent Integration Guide (Japanese)**: `docs/ai-integration.md`
- **Agent Skill**: `skills/reviewdeck/SKILL.md`
- **Linux / Windows Deployment & Migration Guides**: `docs/ops/windows-startup.md`, `docs/ops/reviewdeck.service`

## License

[MIT License](./LICENSE)

---

## 日本語版

AIによる開発成果を、人間がスマートフォン（モバイルPWA）から **Tinder 風スワイプ** で高速確認するための、プロジェクト非依存のビジュアルレビュー＆承認ツールです。

### 特長

- **Tinder 風スマホ体験（レスポンシブ対応）**：カードスタック、ドラッグ時の傾き＋`LIKE` / `NOPE` / `あとで` スタンプ、修正前後比較スライダー、iOS Safari 206 Range 対応の動画再生。
- **コメント付き LIKE / BAD ＋ お手本指定**：コメントなし即スワイプに加え、メモを書いてから `LIKE`（`★ 他もこの感じに揃えて` 指定可）または `BAD` してAIへ渡せる。
- **使い捨て軽量設計**：スクショ・動画は「確定してAIへ返す」または新版置換の瞬間に自動削除。端的な結論テキストとバージョン照合情報だけを残すため重くならない。
- **厳密なバージョン整合性**：すべての承認は不変の `revision`（commit SHA 等）に紐づき、古い版の承認が新版へ誤適用されない。
- **平易な日本語カードの仕組み化**：同梱スキル `skills/reviewdeck/SKILL.md` と CLI リント警告により、専門用語やファイルパスを避けたわかりやすいカード登録を促す。
- **ゼロトークン自動連携＆単体利用**：`reviewdeck check` は未処理結果がない間 `exit 1` で即終了するため、Orca Automations（`--precheck`）や cron で LLM トークン消費ゼロの待機が可能。単体利用（JSONコピー）にも対応。
- **Windows / Linux 完全可搬**：Node.js 24 標準内蔵 `node:sqlite` による単一プロセス＋1データフォルダ構成。

### 動作要件

- **Node.js 24 以上**
- （スマホから非公開アクセスする場合）Tailscale などのプライベートネットワーク

### クイックスタート

```bash
git clone https://github.com/OMrice8383/reviewdeck.git
cd reviewdeck
npm install
npm run build

# この端末からのみアクセス：http://127.0.0.1:4321（保存先は ./data）
node dist/cli/index.js serve --host 127.0.0.1

# 任意：CLI をグローバルリンクして `reviewdeck` コマンドで呼ぶ
npm link
```

既定の接続先はループバックです。サーバーを直接インターネットに公開しないでください。API 認証が有効な場合、画像・動画の表示には専用の Secure Cookie を使うため、スマホからは HTTPS で接続してください。スマホから使う場合も上記の起動方法のまま、Tailscale のアクセス先を信頼するレビュアーに限定し、次を実行してください。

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

### ドキュメント

- **人間向けビジュアル取扱説明書（HTML）**：`docs/manual.html`（ブラウザでそのまま開けます）
- [質問を開発部長に引き渡す設定](docs/ops/director-handoff.md)：対象リポジトリを指定した場合だけ有効です。HTTP `202` は質問の受付を表し、レビューカードは作成されません。通常の画面レビューの手順は変わりません。
- **AIエージェント向け組み込みガイド**：`docs/ai-integration.md`
- **AIエージェント用スキル**：`skills/reviewdeck/SKILL.md`
- **Linux / Windows 常駐・移行ガイド**：`docs/ops/windows-startup.md`, `docs/ops/reviewdeck.service`

### ライセンス

[MIT License](./LICENSE)
