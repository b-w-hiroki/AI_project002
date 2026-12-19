# 投稿準備メモ：つみあげタワー

作成：2026-12-12。アカウント作成と実際の投稿（アップロード・公開操作）はhiroki本人の作業。ここでは投稿に必要な素材と文面を揃える。

## 投稿物

- zip：`dist/tsumiage-tower.zip`（index.html 1ファイル、13,408バイト。ルート直下）
- カバー画像：`shots/cover-630x500.png`（itch.io推奨 630×500。再生成は `node tools/make-cover.mjs`）
- スクリーンショット：`shots/title.png`（タイトル）、`shots/play.png`（プレイ中）、`shots/result.png`（結果）、`shots/mobile.png`（スマホ表示）
- 検証記録：`verify-log.md`

## PLiCy用紹介文

### 短い版（一覧・冒頭用）

積み上げゲーム。揺れる荷物を落として塔を高くする、あと1段で崩れる60秒。

### 通常版

鳥がブロックを吊って左右に運んでいます。タップするとブロックが落ちて、塔の上に積み重なります。

はみ出した部分は切り落とされて破片が落ち、塔は少しずつ細くなります。逆にぴったり重なると幅が少し回復し、3回連続でぴったり決めるとフィーバーで大きく回復します。

高くなるほどブロックの動きは速くなり、カメラが上へスクロールして、空は夕焼けから夜空へ変わっていきます。街の窓明かりが灯る頃には、塔もかなり細くなっているはず。落としたら終了です。

結果画面では段数とランク（S〜D）と称号、ぴったり回数、最大連続、ベストとの差が出ます。「細くなるほど、ぴったりが気持ちいい」積み上げゲームです。

遊び方：タップ／クリック／スペースキーで落とす。音と動きはそれぞれオン／オフ切り替えできます。

## itch.io用紹介文

### 日本語

鳥が運ぶブロックを落として、夕焼けから夜空まで塔を積み上げる。

左右に動くブロックをタップで落とす積み上げゲームです。はみ出しは切り落とされて幅が細り、ぴったり重なると幅が回復。3回連続ぴったりでフィーバー回復。高くなるほど速くなり、空は夕焼けから星空へ変わります。落としたら終了。

- 着地のつぶれと塔の揺れ、切り落とし破片の落下つき
- 結果でランク（S〜D）と称号、ぴったり回数、最大連続、ベストとの差を表示
- 操作：タップ／クリック／スペースキー
- スマホ・PC両対応。音と動きは独立にオン／オフ可

### English (short)

Drop the blocks the bird carries and stack a tower from sunset into the night sky.

A stacking game: tap to drop the moving block. Overhangs are sliced off and the tower gets narrower; a perfect landing restores some width, and three perfects in a row trigger a fever recovery. The higher you go, the faster it moves, and the sky shifts from sunset to starry night. Miss the tower and the run ends.

- Landing squash, tower sway, and falling cut-off pieces
- Ranks (S–D) with titles, perfect count, best streak, and distance to your best
- Tap, click, or press Space
- Works on mobile and desktop. Sound and motion can be toggled separately.

## タグ案

- PLiCy：積み上げ、タワー、タップ、短時間、記録更新、鳥
- itch.io：`stacking`, `tower`, `arcade`, `one-button`, `score-attack`, `html5`, `japanese` / ジャンル：Arcade

## カバー画像（itch.io）

- 要件：最小315×250、推奨630×500。小さく表示されてもタイトルが読めること
- 用意済み：`shots/cover-630x500.png`（実ゲームの要素で構成：夕焼け、街並み、色とりどりの塔、ブロックを吊る鳥、遊び方の1行）
- 撮影手順（作り直す場合）：`node tools/make-cover.mjs` を実行し、出力画像でタイトルの可読性と要素のはみ出しを目視確認する

## PLiCyサムネイル確認結果

開始直後画面はタイトル画面で、`shots/title.png` で確認済み：

- タイトル「つみあげタワー」が大きく読める
- 積まれた塔と、ブロックを吊る鳥が主役として1画面で伝わる
- 遊び方3手順とスタートボタンが画面内に収まっている

## 投稿手順チェックリスト

### PLiCy

- [ ] 副業申請の提出状況を確認する（本人の操作）
- [ ] アカウントを作成する（本人の操作）
- [ ] `dist/tsumiage-tower.zip` をアップロードする（1日10回まで、失敗分も数える。無駄打ちしない）
- [ ] 紹介文（上記）を貼り、タグを設定する
- [ ] 強制テストプレイで開始直後画面（サムネイル）を確認し、1プレイ通す
- [ ] 新着表示は1作者3作品まで。他作との投稿順・間隔を決める

### itch.io

- [ ] アカウントを作成する（本人の操作）
- [ ] プロジェクトを作成し、種別を「HTML」にする
- [ ] `dist/tsumiage-tower.zip` をアップロードし「This file will be played in the browser」を付ける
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

- タイトル：つみあげタワー
- 短い紹介：積み上げゲーム。揺れる荷物を落として塔を高くする、あと1段で崩れる60秒。
- タグ：積み上げ、タワー、タップ、短時間、記録更新、鳥
- 紹介文は上記「通常版」をそのまま使う。zip・サムネイル確認済み。
