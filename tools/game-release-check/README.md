# ゲーム公開前チェック

60秒ゲームの公開前に、仕様たたき台（2026-12-24）の23項目（A必須ゲート10／B品質7／C公開準備6）を実機で判定し、記録をMarkdownで出す単一HTMLツール。

- 開き方：`index.html` をブラウザで開くだけ（ビルド・サーバー不要）
- Aが全項目合格（または対象外）で「公開可」、Aに不合格が1つでもあれば「修正して再点検」
- A9触り心地は実機判定が必須。対象外は不可で、合格には実機の感想の記入が必須。自動確認・デスクトップ確認では代わりにならない
- 画面下にA項目の残りが常時表示され、「次の未判定へ」で未判定項目（A9の感想未記入時は感想欄）へ移動できる
- 入力はブラウザのlocalStorageにだけ保存される。「記録をMarkdownで出す」で点検記録（対象・日付・判定者・合否・実機判定・結論）を生成する

## 検証（2026-12-24、ローカル）

- 項目数：A10＋B7＋C6＝23、重複なし
- JS構文チェック通過、結論ロジック（未判定／公開可／修正して再点検）の単体確認通過
- ローカルHTTP配信で200応答を確認
- 実機（スマホ）での触り心地・表示は未確認。完成表示はしない

## Review regression (2026-12-24)

Run `node tools/game-release-check/review-regression.mjs` from the repository root. Seventeen deterministic assertions exercise the actual inline script with a minimal DOM and simulated storage: initial verdict and progress bar, remaining-count updates, missing/whitespace observation and legacy A9 NA rejection, no NA control for A9, explicit observation and all-pass verdict, local JST midnight date, storage-failure verdict and warning, Markdown export, storage recovery and saved failure state. No packages, network, CI or real device are used. Actual browser/device checks remain outstanding.

A checklist verdict is a record of human observations, not an automated authorization to deploy or release. The regression fixture uses synthetic observation text; it is not a physical-device result.
