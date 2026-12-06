# DEEP OS: 旧ワーカーの質問の受け口

ReviewDeck **サーバー**の起動環境でのみ設定する。無指定は従来通り。クライアント側の設定・再起動や過去レコードの移行は不要。

- `REVIEWDECK_DIRECTOR_REPOS=OMrice8383/deep-os,OMrice8383/deep-os-pos`（例。実際に対象とする repo だけを列挙。ワイルドカード不可）。project は一覧の repo 名か owner/repo と照合する。同名 repo を重複登録しない。送信者が指定した repo は実行先にならない。
- 実行ユーザーから Orchard の通常の設定と耐久ストアにアクセスできること。Linux なら管理者が管理する PATH 上の `orchard-native`、Windows / `.cmd` ラッパー利用環境は `REVIEWDECK_ORCHARD_NATIVE_MJS=C:\path\to\orchard-native\bin\orchard-native.mjs`。後者はサーバーと同じ Node が絶対パスのスクリプトを実行する。シェルは使わない。repo 設定・PATH・スクリプトをワーカーから書き換えられないようにする。
- 先に `director-request` 対応の Orchard を準備し、ReviewDeck をビルドした後、既存の起動方法で **ReviewDeck のみ**再起動する。運用前にループバック/Tailnet と既存の Bearer 認証を確認する。外部プロキシでも URL、リクエスト本文、応答本文、Authorization を記録しない。

## 送信結果

| 入口 | 結果 |
|---|---|
| 従来の visual push | 通常の画面レビューは従来通り 201 |
| 新規 decision / clarification / human-decision | 本人専用と判断できなければ、原文を捨てて `director-request --repo owner/repo [--issue 正整数] --category login\|screen\|credential\|technical --source reviewdeck`。exit 0 ＋検証済みの受付 JSON の場合のみ 202 `cards: [], director_request:{ok, request_id, status}` |
| claimed batch の `release --wait-question` | 受付後 409 ＋ `request_id`。claim は保持し、新しい待機・質問カード・回答は作らない。調査結果を確認してから担当者が通常の手順で続行する。`--wait-issue`、既存の回答・スワイプ・ack は従来通り |
| CLI 不在・タイムアウト・非0・未確認の応答 | 503。カードなし、release もしない。復旧後同一 repo/issue/category で再送（重複排除は Orchard の耐久受付が担当） |
| 複数カードの manifest に対象質問がある | 409。部分登録せず、別々に再送 |

**202 は調査受付で、本人通知・部長着手・解決ではない。** 旧ワーカーがすべての 2xx をカード作成扱いする場合も、人向けデッキには載らない。連携側は `201` と実カードを確認するまで `awaiting-review` を付けない。`status:human_required` だけで本人カードは作成しない。送信時点で既に記録済みのカード・回答は遡及処理しない。

## 本人に依頼する場合

本人カードの発行口は **POST /api/v1/director/personal-card** のみ。ReviewDeck の Bearer 認証と対象 repo の設定が必要。JSON は `{"request_id":"<UUID>"}` のみ許可する。通常の push や manifest に `human_gate` を付けても人には公開しない。未対応サーバーで通常の push にフォールバックしない。

ReviewDeck は固定引数 `orchard-native director-card-proof --request-id UUID` で、部長が確認した同一 repo/issue の最新証拠を再照会する。成功かつ同じ UUID、許可した repo、正整数の issue と evidence、`status:human_required`、`human_gate:{kind,checked,reason,action}` が揃い、具体的な本人理由と一操作が一致したときだけ発行する。判別できない書き方・照合失敗は詳細を返さず 404。証拠が最新で信頼できる部長コメントかの検証は Orchard が担当する。API の送信者は文面・repo・Issue・証拠を指定できない。

例：`mfa` の checked「登録済みアカウントで本人確認画面まで確認済み」、reason「登録者の端末でしか承認できません」、action「今届いた認証通知の『許可』を押してください」。`physical`（電源を入れてください）、`billing`（請求を承認してください）、`irreversible`（削除を承認してください）、`release_approval`（一括配布を承認してください）も種類に対応した事実・本人理由・一操作が必要。TestFlight は `OMrice8383/deep-os#620` の明示承認以外は人に聞かない。

新規は 201、同一証拠の再送は 200、いずれも `{ok:true,request_id,card_id}`。専用 scope で重複や古い回答の上書きを防ぐ。公開するのは照合した項目から生成したカードだけで、元の質問・URL・画像・拡張メタはコピーしない。

## 旧クライアントの直接 push の確認（隔離環境）

1. `npm ci && npm test -- tests/server/director-policy.test.ts`。一時 DB と子プロセスの模擬受け口で旧 push の JSON、固定 argv、receipt 不正、404、wait、真正な画面レビューと本人カードを検査する。本番の DB・Orchard を参照しない。
2. 統合確認は別ポート・空の `--data-dir`・隔離した Orchard ストアを使う。既存の接続プロファイル・トークンを持たない試験用ユーザーで `REVIEWDECK_URL` を隔離 URL に設定し、**古い** CLI の既存引数形式（`reviewdeck push --project deep-os --assignee human-decision --item probe --revision test --title 'ログイン済みですか' --summary '確認用' --issue 17`）で2度送る。媒体・秘密は添付しない。2回とも cards が空で同じ request_id か、`GET /api/v1/cards?project=deep-os` では 0 件か、Orchard 側の同一案件が 1 件かを確かめる。部長着手は別途耐久ステータス/履歴で判定する。
3. Orchard を利用できない隔離構成でも同じ push を行い、503・カード 0 件を確認する。旧カードの掃除・ack・強制リリースはこの確認に不要。画像アップロードはカード作成とは別 API のため、秘密入りスクリーンショットをそもそも送らない。
