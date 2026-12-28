# Kitsune Router へようこそ

**Your models. Your routes.** [ByKitsune](https://bykitsune.com) が保守・支援する、プロバイダー中立・ローカルファーストの AI ゲートウェイです。モデル、アカウント、フォールバック順序は利用者が選択します。ByKitsune アカウントやホスト型 API 購入は不要です。設定した上流へリクエストを送信するため、オフライン推論ではありません。

## 公開状況

2026年12月23日に [GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) が公開されました。npm レジストリの [@bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) は **Bun 1.4.4 以上**でインストール・実行します。コンテナーは別配布です。使用前に GHCR のタグとダイジェストを確認してください。

[変更履歴](/ja/changelog/)では公開版と、その後の JavaScript 版 `master` の修正を分けています。ソースのバージョン表記も 1.1.2 ですが、新しいパッケージの公開や稼働環境への反映を意味しません。Rust 版は別ブランチです。

- 初めて使う場合は[クイックスタート](/ja/getting-started/quick-start/)で接続先を登録し、クライアント用のゲートウェイキーを用意します。
- 既存環境を更新する場合は、[インストールと移行](/ja/getting-started/installation/)を先に確認してください。1.1.2 では初回起動時に古い SQLite のスキーマを更新します。
- 1.1.2 公開後の `master` を使う場合は、[ローカルの Pi や Hermes の設定](/ja/integration/other-tools/)や[キーと期間を指定した使用量の確認](/ja/features/quota-tracking/)も利用できます。[12月28日時点の変更と制限](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md)を確認してください。

| 対象 | 識別子 |
| --- | --- |
| リポジトリ | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm | `@bykitsune/router` |
| コマンド | `kitsune-router` |
| ツールのプロバイダーキー | `kitsunerouter` |
| 正規イメージ | `ghcr.io/bykitsune/kitsune-router` |

## 公式 ByKitsune プロバイダー

現行ソースの **Providers** では ByKitsune を先頭に案内しています。表示順はルーティングの優先順位ではありません。利用する場合だけ **Connect ByKitsune** を選び、[キー管理画面](https://bykitsune.com/dashboard?tab=keys)で発行した上流キーを登録して **Fetch Models** を実行します。上流のベース URL は `https://api.bykitsune.com/v1`、認証は Bearer です。クライアントにはゲートウェイの URL とキー、取得した `bykitsune/<model-id>` を指定します。

## 機能と制限

[クライアント](/ja/integration/other-tools/)からは、単一モデルの ID または自分で作った[コンボ](/ja/features/combos/)を指定できます。プロトコル変換の範囲や、使えるツール・添付形式は送信先によって異なります。[ルーティング](/ja/features/smart-routing/)や任意の圧縮で、無制限の利用枠、一定の削減率、常時稼働が保証されるわけではありません。[使用量の概算](/ja/features/quota-tracking/)は請求書ではなく、価格不明は無料を意味しません。

設定・使用量はローカルの SQLite に保存します。旧クラウド同期は削除済みです。[リモート利用](/ja/deployment/cloud/)には、自分で管理する認証付き HTTPS が必要です。

[移行ガイド](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [MIT ライセンスと上流の著作権表示](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE)。ZenRouter/9Router の貢献者の皆さまに感謝します。
