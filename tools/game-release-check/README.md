# ゲーム公開前チェック

60秒ゲームの公開前に、仕様たたき台（2026-12-24）の23項目（A必須ゲート10／B品質7／C公開準備6）を実機で判定し、記録をMarkdownで出す単一HTMLツール。

- 開き方：`index.html` をブラウザで開くだけ（ビルド・サーバー不要）
- Aが全項目合格（または対象外）で「公開可」、Aに不合格が1つでもあれば「修正して再点検」
- 静的確認（コード・ファイルを見るだけ）では実機項目を合格にしない。A10は説明と最初の10秒の実体験の両方が必要で、C1は提出先の説明文で判定し、HTMLのmeta description・OGPの有無だけで要修正にしない（2026-12-30訂正記録の教訓）
- A9触り心地は実機判定が必須。対象外は不可で、合格には実機の感想の記入が必須。自動確認・デスクトップ確認では代わりにならない
- 入力はブラウザのlocalStorageにだけ保存される。「記録をMarkdownで出す」で点検記録（対象・日付・判定者・合否・残り（未判定）一覧・実機判定・結論）を生成する。残り一覧には未判定の全項目が入る。A9は合格でも感想未記入ならその旨を、旧保存値の対象外は実機判定必須・対象外不可と表示する。不合格は未判定ではないため残り一覧には入れず、各項目の判定と結論で確認する。
- 「.mdで保存」は現在の記録をUTF-8 Markdownとしてダウンロード要求する。初期ファイル名は対象ゲーム名-端末の日付.md（ファイル名に使えない文字・空白はハイフンに置換、空欄はgame-release-check）。保存先や完了はブラウザで確認する。要求に失敗したら表示された記録をコピーできる。ダウンロードは画面の入力や既存保存を変更せず、公開・配信もしない。
- 画面の保存は作品・版別に分離されていない。[点検記録ガイド](records/README.md) に従い、別作品・別版の点検時は旧記録を保存後に新規入力開始。ダウンロード名は仮名なので、版・再点検番号を補い、別ファイルとして保管する。

## 検証（2026-12-24、ローカル）

- 項目数：A10＋B7＋C6＝23、重複なし
- JS構文チェック通過、結論ロジック（未判定／公開可／修正して再点検）の単体確認通過
- ローカルHTTP配信で200応答を確認
- 実機（スマホ）での触り心地・表示は未確認。完成表示はしない

## Review regression (2026-12-24)

Run `node tools/game-release-check/review-regression.mjs` from the repository root. The original thirteen deterministic assertions exercise the actual inline script with a minimal DOM and simulated storage: initial verdict, missing/whitespace observation and legacy A9 NA rejection, no NA control for A9, explicit observation and all-pass verdict, local JST midnight date, storage-failure verdict and warning, Markdown export, storage recovery and saved failure state. No packages, network, CI or real device are used.

A checklist verdict is a record of human observations, not an automated authorization to deploy or release. The regression fixture uses synthetic observation text; it is not a physical-device result.

## Download regression (2026-12-26)

Run the same Node command: 43 deterministic assertions including exact exported Markdown, sanitized name/local date, Blob URL lifecycle, preserved storage, browser status and failure fallback.

With an existing Playwright installation and Google Chrome, run `node tools/game-release-check/browser-regression.cjs`. If the installation is elsewhere, set `PLAYWRIGHT_MODULE` to the absolute path to Playwright. No dependency or browser installation is performed by the script. It runs the real local HTML with isolated synthetic browser state, writes a report, Markdown files and screenshots to a temporary directory (the script prints its path), and makes no HTTP(S) requests.

Windows Chrome 159.0.8154.108: 320×568 and 390×844 PASS. Downloaded UTF-8 records matched the displayed text; old saved input survived the download, reload and a fault-control URL creation failure. Real device, final user-selected save destination and game feel remain untested. No deployment.
