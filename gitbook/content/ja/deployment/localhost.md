# ローカル配置

画面と API は既定で同じポート **20128** を使います。手元の端末だけで利用する場合は、ランチャーの待ち受け先に `127.0.0.1` を明示します。ローカルで起動しても、選択した外部プロバイダーには入力が送信されます。

## 1.1.2 のローカル利用

[インストール](/ja/getting-started/installation/)済みのグローバル版を Bun 1.4.4 以上で起動する例です。初回起動前に強い `INITIAL_PASSWORD` を設定し、更新の場合は旧サービスの停止とバックアップを先に済ませます。

```bash
kitsune-router --host 127.0.0.1
```

| 用途 | 接続先 |
| --- | --- |
| ダッシュボード | `http://localhost:20128/dashboard` |
| OpenAI 互換 API | `http://localhost:20128/v1` |
| ゲートウェイとストレージの状態 | `http://localhost:20128/api/health` |

ダッシュボードのログインとモデル API の認証は別です。クライアントには専用のゲートウェイキーを設定します。別端末の `localhost` はその端末自身です。接続できない場合は無認証でポートを開放せず、[リモート利用の手順](/ja/deployment/cloud/)を確認してください。

起動を確認するには、別のターミナルから `curl -fsS http://127.0.0.1:20128/api/health` を実行します。`kitsune-router --check-install` は起動ファイルの検査だけで、待ち受け中のサービスを調べるコマンドではありません。ポートが使用中なら、既存のプロセスを特定し、起動したターミナルかトレイから終了してください。

## 保存先と停止手順

既定の保存先は `~/.kitsune-router`、Windows では `%APPDATA%\kitsune-router` です。独自の `DATA_DIR` を使う場合は、上の起動コマンドの代わりに次を使います。例のパスを実際の非公開ディレクトリの絶対パスに置き換えてください。

```bash
DATA_DIR=/absolute/private/path kitsune-router --host 127.0.0.1
```

`DATA_DIR` の指定は自動移動より優先されます。停止済みの `~/.zenrouter` や `~/.9router` から自動移行する場合は、空の保存先を先に作らず、[移行ガイド](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)で条件を確認します。元のデータは保持され、既存データへの上書きは行いません。

停止はランチャーの終了操作か `Ctrl+C` で行い、終了を待ちます。利用中の SQLite ファイルだけをコピーせず、全プロセスを止めてから秘密情報・識別子・認証ファイル・証明書を含む保存先全体をバックアップします。作業中の DB や WAL は削除しないでください。

1.1.2 公開後の `master` でリクエストのファイル記録を有効にする場合、`KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES` に正のバイト数を指定すると、プロセスごとに `DATA_DIR/logs` の既存ファイルも含めて新規書き込みを制限できます。古いファイルは自動削除されません。手動で整理した後は再起動してください。使用量の記録とは別の設定です。

[運用ガイド](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md) · [環境変数一覧](https://github.com/ByKitsune/kitsune-router/blob/master/.env.example)
