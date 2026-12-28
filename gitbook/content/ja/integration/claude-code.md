# Claude Code 連携

ゲートウェイを起動し、許可された上流・ゲートウェイキーと Messages 対応ルートを選びます。`my-route` は事前作成するコンボです。ByKitsune アカウントは不要です。

## クライアント環境

Claude Code が `/v1/messages` を追加するため、ベース URL の末尾に **`/v1` を付けません**。リバースプロキシのパスは残します。例えば `https://router.example.com/team/v1` を使っている場合、Claude Code には `https://router.example.com/team` を指定します。

```bash
export ANTHROPIC_BASE_URL="http://localhost:20128"
export ANTHROPIC_AUTH_TOKEN="$KITSUNE_ROUTER_API_KEY"
claude --model my-route
```

`KITSUNE_ROUTER_API_KEY` にはあらかじめ発行したゲートウェイキーを設定します。変数を作るだけでは発行されません。上流の更新トークンは使わないでください。まずは専用のシェルセッションで試します。

## モデルが候補に出ない場合

`CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` を設定すると、Claude Code は `/v1/models` を参照し、ID に `claude` または `anthropic` を含むものを `/model` に表示します。`my-route` のように別の名前を付けたコンボは、作成後に `claude --model my-route` で直接選びます。一覧に出ても、すべてのツールや文書形式が使えるとは限りません。

## トークン数とツールの判定を確認する

1.1.2 公開後の `master` で `POST /v1/messages/count_tokens` が返す `input_tokens` は、ゲートウェイで計算したテキストの概算です。応答ヘッダーの `x-kitsune-router-token-count: local-text-estimate` で区別できます。Anthropic が計測した使用量や残りの利用枠ではありません。

対応する Anthropic のネイティブ Messages でツールの安全性を確認する場合は、最初の `stop_reason` で読み取りを止めず、`message_stop` まで待ちます。`safeguard_results` を `tool_use_id` ごとに照合し、拒否と Claude Code 側の権限設定に従ってください。判定がないことや別の提供元からの応答は、Anthropic による許可を意味しません。

## プロファイルを分ける

ダッシュボードのプリセットは `~/.claude/settings.json` の `env` に設定を追加します。トップレベルの `baseUrl` や `defaultModel` は使いません。変更前にバックアップし、別の接続先の API キーや独自ヘッダーがある場合は専用のプロファイルを用意してください。`CLAUDE_CONFIG_DIR` を使う場合は、Claude Code とゲートウェイの両方に同じ絶対パスを指定します。Claude Desktop の設定は別です。

リモートでは自分で管理する認証付き HTTPS を使います。[連携の詳細](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [診断](/ja/troubleshooting/) · [移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
