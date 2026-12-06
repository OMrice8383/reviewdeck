---
name: reviewdeck
description: Register visual review cards on ReviewDeck, poll for human swipe results with zero LLM tokens, handle LIKE reference comments and BAD rejections, and verify revision approvals.
---

# ReviewDeck Agent Skill

Use `reviewdeck` CLI when human visual judgment is needed (layout, look-and-feel, mobile UX, before/after verification). Do NOT ask humans to review things automated tests or code review can verify.

## Card Writing Rules (Mandatory — Plain Japanese for Non-Technical Scanning)

The human reviews cards quickly on a smartphone while relaxing.
- **NEVER** put file paths (`src/App.tsx`), CSS properties (`z-index`, `flex-shrink-0`), or variable names in `title`, `plain_summary`, or `checklist`.
- **ALWAYS** write `title` (<= 30 chars) and `plain_summary` (1-2 short sentences) in beginner-friendly plain Japanese explaining **what visually changed** and **what to check with human eyes**.
- Put repo, PR, branch, assignee, and technical details in `--pr`, `--branch`, `--assignee`, or `meta`.

Examples:
- ❌ `--title "LoginButton.tsx の white-space: nowrap と padding-inline 修正"`
- ✅ `--title "ログインボタンの余白調整" --summary "ボタン文字が2行に折り返されないように整えました。スマホ幅で右端が切れていないか見てください。"`

## The 5 Core Verbs

### 1. Push cards (split into small, focused visual checks)
```bash
# Single card with before/after comparison
reviewdeck push \
  --project my-app --pr 42 --assignee pm \
  --item login-button-mobile \
  --revision "$(git rev-parse --short HEAD)" \
  --title "ログインボタンの余白調整" \
  --summary "ボタン文字が折り返されないよう整えました。スマホで右端が切れていないか見てください。" \
  --before ./before.png --after ./after.png \
  --preview-url "http://<dev-host>:3000/login"

# Or batch via manifest JSON
reviewdeck push --manifest ./review-cards.json
```
- Keep `item_key` (`--item`) identical when pushing a fixed v2 card so v1 is automatically superseded and v2 shows the previous feedback.

### 2. Zero-token Precheck (for Orca Automations `--precheck` or cron)
```bash
reviewdeck check --project my-app --assignee pm
# Exits 0 only when ready batches exist; exits 1 silently otherwise (0 LLM tokens).
# Use --only-rejected to ignore all-approved batches.
```

### 3. Claim & Export feedback (FIFO 1 batch at a time)
```bash
reviewdeck export --project my-app --assignee pm --claim
```
Check BOTH `rejected_items` AND `approved_items`:
- **`rejected_items`**: Fix every item, capture fresh evidence, push v2 with the new commit SHA and same `item_key`.
- **`approved_items` with `use_as_reference: true` or `comment`**: The human liked this screen and asked to apply its style/feel elsewhere ("他もこの感じに揃えて"). Inspect the liked component's implementation and align sibling screens accordingly.
- **All approved (no rejections, no follow-up comments)**: Proceed to PR summary / task completion.

### 4. Explicitly Ack after work completes
```bash
reviewdeck ack --batch <batch_id>
```
Never ack before all requested fixes and v2 pushes are done. If a run fails and cannot complete, run `reviewdeck release --batch <batch_id>`.

For a separately claimed legacy clarification answer, a cancelled source is neither approval nor an ack target. Verify every replacement, its published approval and the requested follow-up before acknowledging only the answer. If evidence is missing, stop; see [the completion checklist](../../docs/ai-integration.md#旧方式の確認カードに独立した回答バッチがある場合).

### 5. Verify acceptance gate before merge
```bash
reviewdeck verify --project my-app --pr 42 --revision "$(git rev-parse --short HEAD)"
# Add --strict-revision to require every card be approved on HEAD itself.
```

## Orca Automation Recipe (PM on Low-Cost Model)
```bash
orca automations create \
  --name "ReviewDeck pickup (my-app)" \
  --trigger "*/5 * * * *" \
  --precheck "reviewdeck check --project my-app --assignee pm" \
  --provider pi \
  --repo name:my-app \
  --prompt "reviewdeck export --project my-app --assignee pm --claim を実行し、全件承認ならPR承認メモを記して完了処理と reviewdeck ack を行ってください。差し戻しや LIKE のお手本指示がある場合は修正・統一を進め（設計判断が必要な難題のみ上位エージェントへ相談）、新版カードを初心者向けのやさしい日本語で reviewdeck push 後に reviewdeck ack してください。"
```
