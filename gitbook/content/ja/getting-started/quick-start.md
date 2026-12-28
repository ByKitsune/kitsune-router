# クイックスタート

**Your models. Your routes.** 自分が利用できる上流を選び、手元のクライアントを接続します。ByKitsune アカウントや決まったルーティング順序は不要です。

## 1.1.2 ランチャーで初めて起動する

既存の Kitsune Router や旧製品（ZenRouter/9Router）から移行する場合は、**起動前**に旧ゲートウェイと補助プロセスを止め、データ全体を非公開の場所に保存して[移行手順](/ja/getting-started/installation/)を確認してください。

新規の場合は Bun 1.4.4 以上と強い `INITIAL_PASSWORD` を非公開の環境に用意します。[公開版 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) をこの端末からのみ接続できるように起動します。

```bash
bun --version
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

## 設定

1. `http://localhost:20128/dashboard` にログインします。
2. **Providers** で利用権のある上流を接続します。上流の認証情報はここで使います。Gemini CLI や Antigravity の OAuth には[アカウント停止のリスク](/ja/providers/subscription/)があります。
3. **Endpoint & key** で有効なゲートウェイキーを取得し、クライアント側の非公開環境変数 `KITSUNE_ROUTER_API_KEY` に設定します。変数自体はキーを作成しません。上流の API キーや更新トークンをクライアントに渡さないでください。
4. 別のターミナルで次の 2 つを確認します。

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

`/api/health` はゲートウェイとストレージの状態を返します。チャットには `/v1/models` の `data` からモデルの `id` を接頭辞ごとコピーします。埋め込みは `/v1/models/embedding`、画像生成は `/v1/models/image` で用途に合う ID を探します。`my-route` は[自分で作るコンボ](/ja/features/combos/)の例で、組み込みのモデル名ではありません。候補が表示されても、利用枠や推論の成功までは保証されません。

## クライアントから使う

OpenAI 互換クライアントのベース URL は `http://localhost:20128/v1` です。[Codex CLI](/ja/integration/codex/) は Responses を使い、[Claude Code](/ja/integration/claude-code/) には末尾の `/v1` を付けません。設定上のプロバイダー識別子は **`kitsunerouter`**、実行コマンドは **`kitsune-router`** です。

機密情報を含まない短いリクエストを 1 回送り、[Usage](/ja/features/quota-tracking/) で選択したルートと使用量を確認します。テストでも課金されることがあります。失敗したら再送の前に[診断手順](/ja/troubleshooting/)を確認してください。

**特定の接続だけを試す場合**：1.1.2 公開後の `master` では、対象の **Providers → Edit Connection** に **Chat Model ID (optional)** があれば、ここだけはゲートウェイの接頭辞を除いた上流の ID を入力します。**Test Model** は、条件を満たす保存済みの接続に限って実際にチャットを送信します。別のアカウントには切り替わりません。追加料金が発生する場合があるので、一覧の確認だけが目的なら実行は不要です。
