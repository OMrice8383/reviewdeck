# ReviewDeck 運用・移行ガイド（Linux / Windows 共通）

## 1. Tailscale Serve でスマホ向け HTTPS 公開（Tailnet 限定・推奨）

スマホの Safari でホーム画面PWA（フルスクリーン）やワンタップ JSON コピーを快適に使うため、`tailscale serve` で自動 HTTPS 化するのがおすすめです（インターネット一般公開はされず、自分の Tailnet 内からのみアクセス可能）。

```bash
# Linux / Windows 共通
tailscale serve --bg 4321
tailscale serve status
```

表示された `https://<host>.<tailnet>.ts.net` をスマホの Safari で開き、「共有 → ホーム画面に追加」してください。

---

## 2. Linux サーバーでの常駐起動（systemd）

```bash
npm install
npm run build
sudo cp docs/ops/reviewdeck.service /etc/systemd/system/reviewdeck.service
# User と WorkingDirectory (/path/to/reviewdeck) を環境に合わせて編集
sudo systemctl daemon-reload
sudo systemctl enable --now reviewdeck
tailscale serve --bg 4321
```

---

## 3. Windows PC での起動・常駐化

```powershell
cd C:\path\to\reviewdeck
npm install
npm run build
node dist/cli/index.js serve --host 127.0.0.1 --port 4321 --data-dir .\data
```

ログオン時に自動起動したい場合は、タスクスケジューラで「ログオン時」トリガーを作成し、以下を登録してください：
- プログラム: `node.exe`
- 引数: `C:\path\to\reviewdeck\dist\cli\index.js serve --host 127.0.0.1 --port 4321 --data-dir C:\path\to\reviewdeck\data`
- HTTPS 化: `tailscale serve --bg 4321`

---

## 4. 別サーバー／PCへの引っ越し手順（所要約2分）

1. 元のサーバーで ReviewDeck を停止する（Linux 例：`sudo systemctl stop reviewdeck`）。
2. `data/` フォルダ（`reviewdeck.db` と一時 `media/`）を新しいマシンの `reviewdeck/data` へコピーする。
3. 新しいマシンで `reviewdeck serve` と `tailscale serve --bg 4321` を起動する。
4. 各開発マシンの CLI 接続先を切り替える：
   ```bash
   reviewdeck host add new-host https://<new-host>.<tailnet>.ts.net
   reviewdeck host use new-host
   ```
5. スマホのホーム画面ブックマークを新しい URL に差し替える。
