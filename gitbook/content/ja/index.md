# Kitsune Router へようこそ

**Your models. Your routes.** [ByKitsune](https://bykitsune.com) が保守・支援する、プロバイダー中立・ローカルファーストの AI ゲートウェイです。モデル、アカウント、フォールバック順序は利用者が選択します。ByKitsune アカウントやホスト型 API 購入は不要です。設定した上流へリクエストを送信するため、オフライン推論ではありません。

## 公式 ByKitsune プロバイダー

ByKitsune は主要な公式プロバイダーとして一覧の先頭に表示されます。**Providers** で **Connect ByKitsune** を選び、[ByKitsune のキー管理画面](https://bykitsune.com/dashboard?tab=keys)から取得したキーを追加して、**Fetch Models** を選択します。API ベース URL は `https://api.bykitsune.com/v1`、認証は Bearer です。取得した `bykitsune/<model-id>` ルートを使用してください。アカウントとルーティング順序は引き続き利用者が選択します。

この連携は現在のソースコード向けです。

## 公開状況

**Kitsune Router 1.1.1**. インストール前にリリースタグ、npm のパッケージバージョン、コンテナイメージのタグを確認してください。 [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

[1.1.1 の変更点](/ja/changelog/)

| 対象 | 識別子 |
| --- | --- |
| リポジトリ | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm | `@bykitsune/router` |
| コマンド | `kitsune-router` |
| ツールのプロバイダーキー | `kitsunerouter` |
| 正規イメージ | `ghcr.io/bykitsune/kitsune-router` |

## 機能と制限

ルート別制限を持つプロトコル変換、任意のコンボ・アカウント選択、ローカル SQLite、任意の圧縮を提供します。無制限枠、固定削減率、常時稼働は保証しません。概算は請求書ではなく、不明な価格は無料ではありません。旧クラウド同期は削除済みで、リモート利用は認証 HTTPS を備えた自己管理サービスです。

[開始](/ja/getting-started/quick-start/) · [インストール](/ja/getting-started/installation/) · [連携](/ja/integration/other-tools/) · [移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)。MIT と上流の著作権表示、ZenRouter/9Router の貢献者への謝辞を保持します。[LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE)。
