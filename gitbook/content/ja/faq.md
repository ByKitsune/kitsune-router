# よくある質問

## 何ですか？

[ByKitsune](https://bykitsune.com) が保守・支援する、ZenRouter/9Router の流れをくむローカルファーストの AI ゲートウェイです。**Your models. Your routes.** 送信先は自分で選べます。スポンサーが自動で選ばれることはありません。

## 1.1.2 の公開状況は？

[GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) と [npm レジストリの @bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) が公開されています。[インストール](/ja/getting-started/installation/)と実行には Bun 1.4.4 以上を使います。コンテナーのタグ、ダイジェスト、取得権限は [GHCR で別途確認](/ja/deployment/cloud/)してください。

`master` のバージョン表記も 1.1.2 ですが、[公開後のソース変更](/ja/changelog/)は配布済みのランチャーに自動で反映されません。不具合を報告するときは、配布形態と、ソース版ならコミット SHA を添えてください。

## 必須アカウントや順序は？

ByKitsune アカウントは不要です。利用する上流と[コンボ](/ja/features/combos/)の順序は自分で選びます。各サービスの契約、地域、規約、利用枠は引き続き適用されます。特に Gemini CLI と Antigravity の OAuth には[アカウント停止のリスク](/ja/providers/subscription/)があります。

## 一覧にあるモデルが使えないのはなぜですか？

モデル一覧は利用権の証明ではありません。保存済みコンボは、現在使えるメンバーがなくても表示されることがあります。接続先、正確なモデル ID と用途、再認証の要否、クールダウン、[アカウントごとの利用上限](/ja/features/quota-tracking/)を順に確認してください。Quota tracker で行を隠してもルーティングは停止しません。

1.1.2 公開後の `master` では、互換ノードの **Check** で **Listed in catalog** と表示されても、確認できたのは一覧への掲載だけです。実際に生成を試す **Test Model** は、選んだ接続だけを使い、課金されることがあります。[初回の確認手順](/ja/getting-started/quick-start/)

## 無料・無制限？

MIT はソフトウェアのライセンスです。上流の利用料金や機材費、利用枠は別です。圧縮による削減率は一定ではありません。使用量の概算は請求書ではなく、価格やトークン内訳の欠測はゼロを意味しません。

## トークン数だけで料金を計算できますか？

`master` の `POST /v1/messages/count_tokens` はテキストの概算です。生成後に記録される使用量とは異なります。合計だけ報告された場合、入力・出力の内訳やキャッシュ単価は合計から逆算できません。[Usage で対象のキーと期間を選び](/ja/features/quota-tracking/)、提供元の報告額、単価からの見積もり、契約のクレジット消費量を分けて照合してください。

## クライアント設定で何が変わりますか？

パッケージは `@bykitsune/router`、コマンドは `kitsune-router`、ツールのプロバイダー識別子は `kitsunerouter` です。新しい固有の環境変数は `KITSUNE_ROUTER_*`、拡張ヘッダーは `x-kitsune-router-*` を使います。`/v1/*`、`/v1beta/*`、ポート 20128 は変わりません。古い設定ファイルを丸ごと置き換えず、[該当する接続先だけを更新](/ja/integration/other-tools/)します。

## データとクラウドは？

設定と使用量はローカルの SQLite に保存され、旧クラウド同期はありません。外部の推論先や圧縮サービスを選ぶと入力がそのサービスに送られます。機密情報を扱う前に送信先を確認し、不要な連携は無効にしてください。

移行時は全プロセスを止め、絶対パスの `DATA_DIR` 全体と外部の秘密情報をバックアップします。スキーマ 8 で使用量のキー表示が伏せ字になっても、元の設定や過去のコピーまで暗号化・消去されるわけではありません。[移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [運用](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)
