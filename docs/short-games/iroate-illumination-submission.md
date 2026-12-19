# 投稿準備メモ：色当てイルミネーション

作成：2026-12-12。アカウント作成と実際の投稿（アップロード・公開操作）はhiroki本人の作業。ここでは投稿に必要な素材と文面を揃える。

## 季節ものについて（重要）

本作は冬のイルミネーションを題材にした**季節もの**です。クリスマス〜年末年始の時期（12月〜1月）に投稿すると題材と季節が合い、発見されやすくなります。季節を外して投稿する場合は、タイトルとカバーの季節感が弱まる点に注意してください。投稿順を決める際は、Color Match・3秒ジャッジ・間違い探しスプリント（季節を問わない）より先に本作を出す判断もありえます。

## 投稿物

- zip：`dist/iroate-illumination.zip`（index.html 1ファイル、11,001バイト。ルート直下）
- カバー画像：`shots/cover-630x500.png`（itch.io推奨 630×500。再生成は `node tools/make-cover.mjs`）
- スクリーンショット：`shots/title.png`（タイトル）、`shots/play.png`（プレイ中）、`shots/result.png`（結果）、`shots/mobile.png`（スマホ表示）
- 検証記録：`verify-log.md`

## PLiCy用紹介文

### 短い版（一覧・冒頭用）

記憶ゲーム。光る歌を覚えて弾き返すと商店街が点灯していく、音と色の暗記ゲーム。

### 通常版

ツリーに並んだ色とりどりの電球が、順番に光ります。光った順番を覚えて、同じ順にタップしてください。

最初は3個から。ラウンドが進むごとに光る数が1個増え、再生も少しずつ速くなります。色は4色から6色、8色へと増え、途中からは同時に2つ光る「和音ステップ」や、逆の順番で押す「逆再生ボーナス」も入ります。

間違えるとライフが1つ減り（全部で3つ）、正しい順番をゆっくり見せてくれます。「もう一度見る」は1ラウンドに1回だけ。色ごとに音程が違うので、正しく再現できるとメロディになります。

結果画面ではランク（S〜D）と称号、「何個目で間違えたか」の内訳が出ます。冬の夜、どこまで覚えられるか。

遊び方：光る順番を見て、同じ順に電球をタップ。音はオン／オフ切り替えできます。

## itch.io用紹介文

### 日本語

冬の夜、ツリーの電球が順番に光る。覚えて、同じ順にタップできるか。

光る順番を再現する記憶ゲームです。3個から始まり、ラウンドごとに1個増えて再生も速くなります。色は4→6→8色に増え、ROUND 6からは同時に2つ光る和音ステップ（順不同でOK）、5の倍数ラウンドは逆再生ボーナス（得点2倍＋ボーナス）。ライフは3つ、「もう一度見る」は1ラウンド1回。間違えると正しい順番をゆっくり再生します。

- 色ごとに音程の違うチップチューン風の音。正しく押すとメロディになる
- 結果でランク（S〜D）と称号、「何個目で間違えたか」の内訳、ベスト記録と履歴を表示
- 操作：電球のタップ／クリック
- スマホ・PC両対応。音はオン／オフ可

### English (short)

Winter lights blink in sequence. Remember the order and tap it back.

A memory game on a Christmas tree. It starts with 3 lights and adds one every round, playing back faster each time. Colors grow from 4 to 6 to 8; from round 6, chord steps light two bulbs at once (any order), and every 5th round is a reverse-playback bonus (double points). You have 3 lives and one "watch again" per round. A mistake replays the correct order slowly.

- Each color has its own chiptune pitch — correct taps play a melody
- Ranks (S–D) with titles, a per-mistake breakdown ("which step went wrong"), best score and history
- Tap/click the bulbs
- Works on mobile and desktop. Sound can be toggled.

## タグ案

- PLiCy：記憶、イルミネーション、冬、クリスマス、短時間、パズル
- itch.io：`memory`, `simon-says`, `christmas`, `winter`, `arcade`, `puzzle`, `html5`, `japanese` / ジャンル：Puzzle または Arcade

## カバー画像（itch.io）

- 要件：最小315×250、推奨630×500。小さく表示されてもタイトルが読めること（出典：itch.io公式HTML5ドキュメント、2026-12-11確認）
- 用意済み：`shots/cover-630x500.png`（実ゲームの要素で構成：夜空、ツリー、全点灯の電球、遊び方の1行）
- 撮影手順（作り直す場合）：`node tools/make-cover.mjs` を実行し、出力画像でタイトルの可読性と要素のはみ出しを目視確認する

## PLiCyサムネイル確認結果

PLiCyは強制テストプレイ中に開始直後の画面を自動撮影する（出典：`~/workspace/your_files/color-match-plicy-posting-doc.md`）。本作の開始直後画面はタイトル画面で、`shots/title.png` で確認済み：

- タイトル「色当てイルミネーション」が大きく読める
- 夜空とツリー、色づいた電球（3つが強く光るデモ点灯）で、イルミネーションの題材が1画面で伝わる
- 遊び方3ステップとスタートボタンが画面内に収まっている

## 投稿手順チェックリスト

### PLiCy

- [ ] 副業申請の提出状況を確認する（本人の操作）
- [ ] アカウントを作成する（本人の操作）
- [ ] `dist/iroate-illumination.zip` をアップロードする（1日10回まで、失敗分も数える。無駄打ちしない）
- [ ] 紹介文（上記）を貼り、タグを設定する
- [ ] 強制テストプレイで開始直後画面（サムネイル）を確認し、1プレイ通す
- [ ] 新着表示は1作者3作品まで。Color Match・3秒ジャッジ・間違い探しスプリントとの投稿順・間隔を決める（本作は冬の季節もののため、時期を優先する判断もあり）

### itch.io

- [ ] アカウントを作成する（本人の操作）
- [ ] プロジェクトを作成し、種別を「HTML」にする
- [ ] `dist/iroate-illumination.zip` をアップロードし「This file will be played in the browser」を付ける
- [ ] 埋め込み寸法を540×720（3:4の固定ステージ）に設定し、全画面ボタンとモバイル対応を有効にする
- [ ] カバー画像 `shots/cover-630x500.png` とスクリーンショット3枚（title／play／result）を設定する
- [ ] 紹介文（上記）とタグを設定する
- [ ] Generative AI disclosure に正確に答える（本作はコードと文面にAI支援を使っている）
- [ ] 価格を決める（無料／投げ銭／有料。判断はhiroki）
- [ ] Draftで公開前確認（別ブラウザで1プレイ）→ Publicにする

## 公開後の確認

- [ ] 公開URLを別ブラウザ（またはシークレットウィンドウ）で開き、1プレイ通せる
- [ ] サムネイル／カバーが意図どおり表示される
- [ ] 紹介文と実ゲームが一致している
- [ ] プレイ数・反応を記録し、戦略シートの指標（累計プレイ、タイトル別プレイ）に入れる

## PLiCy投稿文（最終形・貼るだけ）

- タイトル：色当てイルミネーション
- 短い紹介：記憶ゲーム。光る歌を覚えて弾き返すと商店街が点灯していく、音と色の暗記ゲーム。
- タグ：記憶、イルミネーション、冬、クリスマス、短時間、パズル
- 紹介文は上記「通常版」をそのまま使う。zip・サムネイル確認済み。
