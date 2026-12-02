# インストール

ランチャーの要件は **Node.js >=22.19.0** です。

**1.0.8 は npm・GitHub Release・正規 GHCR に公開済みです。** SQLite/tray の依存保持を修正しています。公開物の識別子、検証結果と取得方法は [公開確認記録](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)を参照してください。GHCR の匿名 pull-grant では HTTP 401 を観測しており、認証付き取得とは別に扱います。この応答だけでは visibility が private とも、公開ワークフローの書込権限が不足したとも判断しません。

**1.0.7 の配布履歴と既知の問題:** 不変ソース `b7f77d07` から npm・GHCR・GitHub Release に配布された 1.0.7 では、逐次 `--no-save` インストールで SQLite/tray が互いに削除される問題が確認されました。修正内容と各チャネルの実結果は [公開確認記録](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)を参照してください。旧タグと成果物の履歴は変更しません。

**1.0.2 の履歴（当時の確認）:** **1.0.2 ソース検証済み、コンテナは private で配布済み、npm ブロック中です。** Runtime は `65c8b97d` のまま。Recovery `40485038668` の認証付き digest/provenance/SPDX 読戻しと配布イメージ smoke に成功しました。最新確認は **private**、Public 選択は未確認、匿名 grant HTTP 401。下記のソース手順または [許可済み private コンテナ](/ja/deployment/cloud/) を利用してください。npm `@bykitsune/router` は E403/公開読戻し HTTP 404、token 交換未確認。以下のコマンドは npm 配布/readback 確認後のみ、**Node.js >=22.19.0** が必要です。[証拠](/ja/changelog/)。

## 1.0.8 ランチャー

```bash
npx @bykitsune/router@1.0.8
# または:
npm install -g @bykitsune/router@1.0.8
kitsune-router
```

確認は `npm ls -g @bykitsune/router`、削除は `npm uninstall -g @bykitsune/router`。データ削除は不要です。権限問題のために npm スクリプトを安易に sudo 実行しないでください。

ランチャーは既定で全インターフェースに bind する場合があります。ローカル限定は `--host 127.0.0.1` を追加し、`kitsune-router --help` で確認します。local-first はネットワーク隔離の保証ではありません。

## ソースから実行

確認済み正規リポジトリか既存チェックアウトのルートで実行し、`app/` は使いません。

**新規**だけで、チェックアウト外の非公開 `kitsune-router.source.env` に秘密を一度生成します（POSIX shell/Node.js）。`next dev` はランチャーの生成を使わず、32 文字以上の強い `JWT_SECRET` がなければログイン失敗します。更新時は既存の有効 JWT/API/識別秘密と絶対 `DATA_DIR` を [移行手順](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) で保持します。他の例の値は新規だけで見直し、`kitsune-router.source.env` を公開・コミットしません。

ソースからの開発と本番運用には Bun を使用してください。以下は Node.js 互換モードの手順です。 [Bun でのソースインストール](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
node --input-type=module - "$kitsune_env" "$PWD/.data" <<'NODE'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
NODE
chmod 600 "$kitsune_env"
npm ci
node scripts/check-installed-dependencies.mjs
# Parse env as data; keep --env-file out of Next worker NODE_OPTIONS.
node --env-file="$kitsune_env" -e '
const result = require("node:child_process").spawnSync(process.execPath,
  ["node_modules/next/dist/bin/next", "dev", "--port", "20128", "--hostname", "127.0.0.1"],
  { env: process.env, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
'
```

本番ソース実行は `npm run build:node` の後に `HOSTNAME=127.0.0.1 node --env-file="$kitsune_env" .next/standalone/custom-server.js`。`DATA_DIR` は絶対パスとし、公開前に強い `INITIAL_PASSWORD` を設定します。

既定は `~/.kitsune-router`、Windows は `%APPDATA%\kitsune-router`。現行 DB は `db/data.sqlite` で、`db.json` ではありません。秘密・識別子・auth・証明書も保持します。旧状態は停止後に全体をバックアップし、明示 `DATA_DIR` は移動しません。[移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md) · [開始](/ja/getting-started/quick-start/)。現行テスト・ビルド成功は主張しません。
