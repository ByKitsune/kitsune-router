# クイックスタート

**Your models. Your routes.** ByKitsune アカウントや固定の順序は不要です。ランチャーは Node.js >=22.19.0 が必要です。

**Kitsune Router 1.1.1**. インストール前にリリースタグ、npm のパッケージバージョン、コンテナイメージのタグを確認してください。 [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

## 1.1.1 ランチャー

```bash
npx @bykitsune/router@1.1.1 --host 127.0.0.1
```

## 設定

1. 非公開環境に強い `INITIAL_PASSWORD` を設定し、`http://localhost:20128/dashboard` を開きます。
2. 利用権のある上流を OAuth/API キーで接続します。ゲートウェイは契約や無制限枠を付与しません。
3. ゲートウェイキーを発行・取得し、クライアント環境の `KITSUNE_ROUTER_API_KEY` に保持します。変数自体はキーを作りません。
4. 実際に有効なモデルか、事前に作成した `my-route` コンボを選びます。

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

ヘルスはゲートウェイ・ストレージの確認であり、上流権限の証明ではありません。OpenAI 互換基底 URL は `http://localhost:20128/v1`。キー識別子は **`kitsunerouter`**、コマンドは **`kitsune-router`**。[Codex](/ja/integration/codex/) と [Claude Code](/ja/integration/claude-code/) の違いを確認してください。

移行前に旧ゲートウェイと補助プロセスを止め、非公開状態全体をバックアップして [移行ガイド](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) を読んでください。改名のために空ボリュームや新しいソルト・ルート証明書へ交換しないでください。
