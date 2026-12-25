# Cline 連携

[初回設定](/ja/getting-started/quick-start/)を済ませ、Cline の **OpenAI Compatible** を選びます。提供元に直接ログインするモードでは、カスタム URL を使わずに送信される場合があります。

```text
Base URL: http://localhost:20128/v1
API key: 発行済みゲートウェイキー
Model ID: 有効モデルまたは設定済みコンボ
```

**Model ID** には認証付き `/v1/models` にある ID を接頭辞ごと入力します。プリセットを使うときは、既存のエディター設定を残して変更箇所だけを確認します。カスタムプロバイダーの識別子は `kitsunerouter`、実行コマンドは `kitsune-router` です。

## チャットは通るのにツールが動かない場合

1. 機密情報を含まない短いテキストだけを 1 回送り、ゲートウェイの **Usage** に記録されたか確認します。モデルテストでも課金される場合があります。
2. 同じモデルで、読み取り専用のツールを 1 つだけ試します。画像を添付する場合は別に試し、どの入力で失敗するかを切り分けます。モデル一覧だけでは機能や利用権を判定できません。
3. 1.1.2 公開後の `master` では、エラーのリクエスト ID で **Console log** と、記録を有効にした **Usage → Request details** を照合できます。途中で引数の受信が止まった場合は、実行履歴を確認するまで同じ操作を繰り返さないでください。

429/503 では `Retry-After` を確認します。リモートには自己管理の認証付き HTTPS を使います。ByKitsune アカウントは不要です。[連携の詳細](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [安全な診断](/ja/troubleshooting/)
