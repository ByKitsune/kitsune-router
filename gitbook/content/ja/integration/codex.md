# Codex CLI 連携

コマンドは `kitsune-router`、プロバイダーキーは **`kitsunerouter`**。許可された上流と発行済みゲートウェイキーが必要です。Codex/OpenAI 契約や全機能を付与するものではありません。

## 設定

既存の `~/.codex/config.toml` をバックアップし、次の項目だけを反映します。`config.json` ではありません。`CODEX_HOME` を変更している場合は、Codex とゲートウェイの両方から同じ既存ディレクトリを参照できるようにしてください。

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

`KITSUNE_ROUTER_API_KEY` にはゲートウェイで発行したキーを非公開の環境で設定します。変数を定義するだけではキーは発行されません。プリセットでは同じゲートウェイの保存済み認証情報を再利用できるため、設定ファイルを共有しないでください。`auth.json` やほかのプロバイダー、エージェントの設定を削除する必要はありません。

## モデルの選び方

Codex の選択画面には同梱のモデル一覧が表示されることがあります。ゲートウェイの認証付き `/v1/models` で有効な ID を調べ、`model` または `codex --model` に直接指定してください。`codex --model my-route` を使う場合は、先に Responses に対応する[コンボ](/ja/features/combos/)を作成します。

GPT-6.3 Astra なら、Codex 契約は `cx/gpt-6.3-astra`、OpenAI API キーは `openai/gpt-6.3-astra` を選びます。表示名が同じでも契約・上限・料金は別です。1.1.2 公開後の `master` で Codex 接続のモデルを絞っている場合は、指定した ID 自体が対象か確認してください。別の派生モデルまで自動で許可されるわけではありません。

## 出力上限や履歴の圧縮で失敗する場合

- **`400 invalid_output_budget`**：`master` で Codex を上流に使う通常の HTTP 生成では、`max_output_tokens` を指定するなら 16 以上の整数にします。1 トークンの試験要求も自動で引き上げません。省略時にゲートウェイが既定の上限を追加することもありません。
- **履歴の圧縮**：対応ルートの `POST /v1/responses/compact` は JSON 応答専用です。V2 では通常の `POST /v1/responses` の `input` 末尾に `compaction_trigger` を 1 件置きます。空でない `encrypted_content` を含む完了済みの `compaction` 項目を受け取るまで元の履歴を残し、次のターンにはその項目を改変せず渡します。
- **入力トークンの計数**：`POST /v1/responses/input_tokens` は対応する OpenAI API キーへの直接ルート専用です。Codex の OAuth、コンボ、互換ノードでは使えません。失敗しても生成リクエストで代用しません。

`/api/health` の成功は上流の権限や PDF 対応を保証しません。応答が途中で切れたら、同じツール操作や有料生成を再送する前に[実行状況を確認](/ja/troubleshooting/)します。リモートには自分で管理する認証付き HTTPS の `/v1` を使います。

[連携詳細](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [処理速度](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md) · [移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
