# VPS とコンテナー

別の端末から使う場合も、ゲートウェイは**利用者自身が管理**します。トンネルはそのゲートウェイへの接続手段で、設定や OAuth 情報をクラウドに同期する機能ではありません。ByKitsune アカウントも、指定のプロバイダー順序も不要です。

## ソースサービス

Bun 1.4.4 以上で[ソース版の手順](/ja/getting-started/installation/)に従い、チェックアウトのルートで依存関係を固定してビルドします。実行時の環境ファイルはチェックアウト外で保護し、絶対パスの `DATA_DIR` と既存の秘密情報を使います。新規環境では強い `INITIAL_PASSWORD` を設定します。サービス定義やイメージに秘密情報を書き込まないでください。

## コンテナー

[GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) と [npm パッケージ](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2)の公開状況から、GHCR のタグの有無や匿名で取得できるかどうかは判断できません。使用するアカウントの権限で対象のタグを調べます。

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.2
```

`linux/amd64` とダイジェストを確認できた場合だけ、`KITSUNE_ROUTER_IMAGE` に `ghcr.io/bykitsune/kitsune-router@sha256:` と確認したハッシュをつなげて設定します。取得できなければ `latest` に切り替えず、権限・タグを確認するか[ソースからビルド](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md)してください。Docker Hub の公開状況も別です。

### 確認したイメージを使う Compose の例

新規環境では非公開の `./data` と強い `INITIAL_PASSWORD` を用意します。更新時は旧コンテナーを停止して全データをバックアップし、例の `./data` ではなく**既存のボリュームとマウント先**を使ってください。

```yaml
services:
  kitsune-router:
    image: "${KITSUNE_ROUTER_IMAGE:?Set the verified image and digest}"
    platform: linux/amd64
    restart: unless-stopped
    stop_grace_period: 20s
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set a strong dashboard password}
```

コンテナー内の既定の `DATA_DIR` は `/app/data` です。独自の絶対パスで運用していた場合は、同じディレクトリにマウントします。空のボリュームへの変更は移行になりません。SQLite、秘密情報、`auth/`、証明書をまとめて保持します。[移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md)

## 信頼境界

- ホストの 20128 番ポートはループバックに限定し、ファイアウォールと認証付き HTTPS のリバースプロキシを使います。`https://router.example.com/v1` は自分の公開 URL に置き換える例です。Headroom や MITM の管理機能は外部に公開しません。
- 信頼するプロキシは、実際の接続元アドレスを `X-Forwarded-For` の末尾に追加します。組み込みサーバーがこの末尾のアドレスを採用するのは、直接の接続元がループバックの場合だけです。`X-Real-IP` 単独やクライアントが送った値を信用しないでください。リクエストサイズと待機時間に上限を設け、SSE の応答はバッファリングしません。
- 公開後の `master` では、`KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS` はリクエスト間の待機時間、`KITSUNE_ROUTER_STREAM_HEADERS_TIMEOUT_MS` は上流の応答ヘッダーを待つ時間です。進行中のストリームの総時間を制限する設定ではありません。[環境変数](https://github.com/ByKitsune/kitsune-router/blob/master/.env.example) · [運用](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)

### 同時アップロードを制限する

1.1.2 公開後の `master` のスタンドアロン版では、`KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` に正のバイト数を設定すると、プロセスごとに受け付ける本文の合計を制限できます。未設定または `0` ではこの追加制限はありません。圧縮した本文には展開用の枠も確保し、ストリーミング中も応答が終了するまで枠を使います。

枠が足りないと `503` と `Retry-After: 1` が返ります。上流の利用枠不足とは異なります。同時アップロード数と長時間続く応答を確認してください。この設定はプロセス全体のメモリ上限ではありません。

## プロバイダー用リレー

ダッシュボードの **Proxy pools → Deploy Relay** でホスティング先を選びます。組み込みカタログを使う場合は **Additional HTTPS origins** を空欄にします。独自またはリージョン固有のエンドポイントには、その HTTPS オリジンを最大 32 件追加できます。指定したオリジンだけを許可するには **Custom origins only** を選びます。既存のリレーを自動選択に切り替えるには、新しいリレーをデプロイしてテストした後、プロバイダー接続に割り当てます。 [リレーの設定](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/OPERATIONS.md#network-workspace-and-managed-relays)
