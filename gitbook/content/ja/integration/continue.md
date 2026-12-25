# Continue 連携

Continue の設定形式は版で異なります。現行 OpenAI 互換設定を使い、古い JSON/YAML で全体を上書きしないでください。

```text
API base: http://localhost:20128/v1
API key: 発行済みゲートウェイキー
Model: 有効な正確 ID または作成済みコンボ
```

## 役割ごとにモデルを選ぶ

- **チャット**：認証付き `/v1/models` の `id` を接頭辞も含めて指定するか、作成済みのチャット用コンボを使います。
- **埋め込み**：**Media providers → Embedding** で接続を確認し、`/v1/models/embedding` で対応する ID を探します。OpenAI 互換の埋め込み先は `/v1/embeddings` です。チャットと同名でも用途が一致するとは限りません。
- **補完**：使用中の Continue が送る形式とルートの対応を確認します。チャットが成功してもコード補完の動作までは確認できません。

索引作成だけが失敗したら、まず埋め込み用の接続・権限・モデル ID を調べます。確認用には機密情報を含まない小さなファイルを使い、プロジェクト全体を外部サービスに送信してよいか判断してから索引を作成してください。

カスタムプロバイダー識別子は **`kitsunerouter`**、実行コマンドは **`kitsune-router`** です。ほかのプロバイダー、コンテキスト、エディターの設定は残し、キーはコミットしません。リモートでは自己管理の認証付き HTTPS `/v1` を使います。ByKitsune アカウントは不要です。[連携の詳細](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [診断](/ja/troubleshooting/)
