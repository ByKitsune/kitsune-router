# VPS とコンテナー

リモートは**自己管理**ゲートウェイで、付属 hosted サービスではありません。localhost は要求するマシンです。ByKitsune や固定プロバイダー順序は不要です。

## ソースサービス

Bun >=1.4.4、固定依存、ルート build を [手順](/ja/getting-started/installation/) に従って使います。管理サービスに非公開の絶対 `DATA_DIR`、安定秘密、強い初期パスワードを設定し、unit・image に秘密をコミットしません。

## コンテナー

Compose の例では Linux amd64 向けに `ghcr.io/bykitsune/kitsune-router:1.1.0` を指定します。

**Kitsune Router 1.1.0**. インストール前にリリースタグ、npm のパッケージバージョン、コンテナイメージのタグを確認してください。 [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

**1.0.2 の履歴（当時の確認）:** **GHCR 1.0.2 は配布済みですが private です。** Recovery `40485038668` は tooling `802c61bf` と不変 runtime `65c8b97d` を使用し、認証付き digest/provenance/SPDX 読戻しと配布イメージ smoke に成功。`1.0.2`/`latest` index は `sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`。以下は許可済み private GHCR アクセス、または Public 設定・匿名読戻し確認後のみ使用してください。Public 選択は未確認、匿名 grant は HTTP 401。**linux/amd64 のみ**。[Digest pin と証拠](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md)。

### 1.1.0 の構成例

```yaml
services:
  kitsune-router:
    image: ghcr.io/bykitsune/kitsune-router:1.1.0
    platform: linux/amd64
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set a strong dashboard password}
```

有効 `DATA_DIR` の既存 volume/mount を保持します。既定 `/app/data`、対応する独自パスも維持できます。新しい空 volume は移行ではありません。Docker Hub への公開は、この GHCR 記録から推定しません。[Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md)。

## 信頼境界

認証 HTTPS、firewall、有限 body/timeout と SSE buffering 無効化を使います。信頼プロキシは実 peer を `X-Forwarded-For` に追加し、入力をそのまま転送しません。Headroom/MITM 制御を公開しません。`https://router.example.com/v1` は自己配置の例です。全状態を停止後に保存し、パス・秘密・証明書を保持します。[移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [運用](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)。デプロイ・スキャン成功の主張ではありません。
