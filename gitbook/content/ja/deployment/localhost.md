# ローカル配置

画面と API は **20128** を共有し、既定 3000 ではありません。

**Kitsune Router 1.1.0**. インストール前にリリースタグ、npm のパッケージバージョン、コンテナイメージのタグを確認してください。 [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [`ghcr.io/bykitsune/kitsune-router:1.1.0`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/DOCKER.md)

## 1.1.0 のローカル利用

- Dashboard: `http://localhost:20128/dashboard`
- API: `http://localhost:20128/v1`
- Health: `http://localhost:20128/api/health`
- State: `~/.kitsune-router` または `%APPDATA%\kitsune-router`

```bash
DATA_DIR=/absolute/private/path kitsune-router
```

明示 `DATA_DIR` は優先され、移動しません。ランチャーか `Ctrl+C` で停止し、広範囲 kill・同時書き込みを避けます。SQLite・秘密・識別子・auth・証明書を停止後に全体保存し、稼働中への復元や権限緩和をしません。

移行は停止済み `~/.zenrouter`/`~/.9router` を検証コピーし、原本保持・上書き拒否します。[ガイド](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)。ソルト・信頼根を保持し、強い初期パスワードを設定します。ソースは絶対パスを使い、古い Node 20/`db.json` 手順でなく [運用](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md) と `.env.example` を参照してください。
