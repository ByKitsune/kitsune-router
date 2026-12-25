# その他のツールと SDK

OpenAI 互換基底 `http://localhost:20128/v1`、発行済みキー、有効モデル・コンボを使います。プロバイダー **`kitsunerouter`** とコマンド **`kitsune-router`** を混同しないでください。

## Python

OpenAI SDK の例です。`KITSUNE_ROUTER_API_KEY` にはゲートウェイで発行したキー、`KITSUNE_ROUTER_MODEL` には認証付き `/v1/models` で確認した ID を設定します。上流の更新トークンは使いません。テストでも課金されることがあるため、この例では SDK の自動再試行を無効にします。

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:20128/v1",
    api_key=os.environ["KITSUNE_ROUTER_API_KEY"],
    max_retries=0,
)
response = client.chat.completions.create(
    model=os.environ["KITSUNE_ROUTER_MODEL"],
    messages=[{"role": "user", "content": "Hello"}],
)
print(response.choices[0].message.content)
```

これは SDK 側だけの設定です。ゲートウェイの[試行上限](/ja/features/smart-routing/)は別に適用されます。応答の途中で切断された場合や、上流で処理されたか不明な場合は、再送前に使用量と実行結果を確認します。

## OpenCode

V1 は `provider.kitsunerouter`、V2 は `providers.kitsunerouter` の `package` と `settings` を使います。`opencode.json` と `opencode.jsonc` が両方ある場合は、先にどちらを編集するか決めてください。既存のモデル・エージェント設定やコメントは保持します。

ゲートウェイのルート名の前に `kitsunerouter/` を付けます。例えば作成済みのコンボなら `kitsunerouter/my-route`、ルートが `provider/team/model` なら `kitsunerouter/provider/team/model` です。`opencode models` で登録名を確認します。[設定例と JavaScript SDK](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md)

## 画像を編集するクライアント

1.1.2 公開後の `master` では、対応する送信先に限り `POST /v1/images/edits` で JSON または `multipart/form-data` を受け付けます。テキスト用のモデルではなく画像編集に対応する ID を指定します。上流が受け付けた可能性があれば、結果が見えなくても自動で再送しないでください。

参照画像をインラインに変換する処理では、同じリモート画像は 1 回だけ取得しますが、入力に現れる回数はそれぞれ数えます。1 組につき最大 16 件、デコード後は 1 件 10 MiB、合計 32 MiB、同時ダウンロードは最大 3 件です。送信先独自の制限も適用されます。

リモートには自分で管理する認証付き HTTPS を使います。[Codex の TOML](/ja/integration/codex/) · [Claude Code の URL](/ja/integration/claude-code/) · [診断](/ja/troubleshooting/) · [移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
