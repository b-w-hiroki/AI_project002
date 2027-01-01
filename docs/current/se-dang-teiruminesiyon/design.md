# 色当てイルミネーション — 実装設計書

確認日: 2027-01-02。実装基準: `d1e35db997c7c641922556d42121d68ff16265d5`。
[仕様書](spec.md) / [文書更新手順](../../documentation-workflow.md)

## 責務
[App.tsx](../../../games/se-dang-teiruminesiyon/client/src/App.tsx) が title / game / result と watch / input / shake / wrong / clear を管理し、表示・タップ・再生・結果を制御する。
[gameLogic.ts](../../../games/se-dang-teiruminesiyon/client/src/gameLogic.ts) が出題、和音・逆順、応答判定、点数、再生間隔、建物の手がかりを扱う。再生間隔560ms、チャンクサイズ3、追加間隔380msである。
音のオン／オフと点灯済み建物は localStorage の illumination-sound / iroate-buildings-v1 に記録される。

## APIと配信の境界
[api.ts](../../../games/se-dang-teiruminesiyon/client/src/api.ts) はSDKによる型付きRPCを使用する。[actions.ts](../../../games/se-dang-teiruminesiyon/server/src/actions.ts) では getStats が最大200件の範囲の成績と直近5件を返し、recordRun が入力範囲を検証して結果を記録する。[schema.ts](../../../games/se-dang-teiruminesiyon/server/src/schema.ts) が保存スキーマである。サーバーの実行環境は今回起動していない。
[package.json](../../../games/se-dang-teiruminesiyon/package.json) はHatch SDKを環境固有のファイル参照で取り込む。通常の6ゲームCIがこの作品の起動・保存を検証するという意味ではない。
[index.html](../../../games/se-dang-teiruminesiyon/client/index.html) はクライアントの入口。PR #498の変更対象は言語・メタ情報に限定し、ゲームロジック、設定、永続化、API、配信を変更しない。

## 検証・保留
文書リンクと変更影響記録はドキュメント検査で確認する。ブラウザ／実機でタップ、再挑戦、音声、和音、逆順、保存などは別途検証が必要。A9/C1は未判定のまま維持し、[投稿準備メモ](../../short-games/iroate-illumination-submission.md) を実際の掲載済み紹介文とみなさない。
