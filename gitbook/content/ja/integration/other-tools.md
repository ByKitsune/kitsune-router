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

`master` の `POST /v1/responses/input_tokens` で入力を数える場合は、対応する OpenAI API キーの直接ルートと、本文に含めたテキストまたはテキストメッセージを使います。画像、保存済みの会話への参照、ホスト型ツール、生成用のパラメーターは渡しません。上流から計数結果を取得できない場合はエラーになり、生成やローカルの概算には切り替わりません。

## Pi、Hermes、jcode

1.1.2 公開後の `master` では、**CLI Tools** からゲートウェイを実行するユーザーの設定を編集できます。先に設定ファイルをバックアップしてください。別の端末やコンテナーでゲートウェイを動かしている場合、ブラウザーを開いた端末の設定は変わりません。クライアント側で **Manual Config** の内容を反映します。

- **Pi**：**Add Model** で個別に選ぶか、**Add all active models** で候補をまとめて追加します。**Edit** でテキスト・画像入力、推論レベル、コンテキストと出力の上限を確認してから **Apply** を押します。既定の設定先は `~/.pi/agent/models.json` です。変更する場合は `PI_CODING_AGENT_DIR` にディレクトリの絶対パスを指定します。プレビューの `$KITSUNE_ROUTER_API_KEY` は実際のキーではありません。
- **Hermes**：`~/.hermes` または `HERMES_HOME` に指定した絶対パスの下で、既定または名前付きのプロファイルを選びます。適用やリセットの前に対象を確認してください。別のプロファイルにキーを一括で配る操作ではありません。
- **jcode**：複数モデルを選ぶと、先頭が既定になります。起動時に別のモデルが選ばれる場合は、保存した順番を確認してください。

画面に表示される開発元の公開バージョンは参考情報です。インストール済みの版や通信時の識別情報とは限らず、別のクライアントを名乗る許可にはなりません。

## OpenCode

V1 は `provider.kitsunerouter`、V2 は `providers.kitsunerouter` の `package` と `settings` を使います。`opencode.json` と `opencode.jsonc` が両方ある場合は、先にどちらを編集するか決めてください。既存のモデル・エージェント設定やコメントは保持します。

ゲートウェイのルート名の前に `kitsunerouter/` を付けます。例えば作成済みのコンボなら `kitsunerouter/my-route`、ルートが `provider/team/model` なら `kitsunerouter/provider/team/model` です。`opencode models` で登録名を確認します。[設定例と JavaScript SDK](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md)

## 画像を編集するクライアント

1.1.2 公開後の `master` では、対応する送信先に限り `POST /v1/images/edits` で JSON または `multipart/form-data` を受け付けます。テキスト用のモデルではなく画像編集に対応する ID を指定します。上流が受け付けた可能性があれば、結果が見えなくても自動で再送しないでください。

参照画像をインラインに変換する処理では、同じリモート画像は 1 回だけ取得しますが、入力に現れる回数はそれぞれ数えます。1 組につき最大 16 件、デコード後は 1 件 10 MiB、合計 32 MiB、同時ダウンロードは最大 3 件です。送信先独自の制限も適用されます。

リモートには自分で管理する認証付き HTTPS を使います。[Codex の TOML](/ja/integration/codex/) · [Claude Code の URL](/ja/integration/claude-code/) · [診断](/ja/troubleshooting/) · [移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
