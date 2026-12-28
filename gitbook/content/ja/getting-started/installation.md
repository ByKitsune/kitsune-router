# インストール

[公開版 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) のランチャー、ソース版ともに **Bun 1.4.4 以上**が必要です。`bun --version` で確認してください。配布先は [npm レジストリ](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2)ですが、Node.js や npm でのインストール・実行には対応していません。

## 既存環境を更新・移行する場合

**インストールや初回起動の前に**、次の作業を済ませてください。新規用の秘密情報生成手順は使いません。

1. ゲートウェイ、トレイ、MITM・トンネルなどの補助プロセス、ほかの書き込み元を停止します。データディレクトリ全体を非公開の場所にバックアップし、復元できることを確認します。`db/data.sqlite` だけでなく、`secrets.json`、`machine-id`、`auth/`、`mitm/` なども必要です。
2. サービスで実際に使っている `JWT_SECRET`、`API_KEY_SECRET`、`MACHINE_ID_SALT`、外部の環境ファイルを安全に保管します。既存の絶対パス `DATA_DIR` とボリュームを維持してください。信頼済みのルート証明書やソルトを改名のために交換しないでください。
3. 既定の保存先は macOS/Linux では `~/.kitsune-router`、Windows では `%APPDATA%\kitsune-router` です。`DATA_DIR` を指定するとその場所を使い、ディレクトリは移動しません。未指定で移行先がない場合は、停止済みの `~/.zenrouter` または `~/.9router` から検証済みのコピーを作成できます。元のデータは残り、既存のデータには自動で統合されません。
4. 1.1.2 は Bun 内蔵の `bun:sqlite` を使います。古い DB は、移動しない場合も初回起動時に復元用スナップショットを検証してからスキーマ 8 に更新します。コピー用の空き容量を確保してください。検証に失敗したら、ロックや WAL を削除せず[移行・復旧手順](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)を確認します。

更新後はログイン、接続、コンボ、キー別の使用量を確認します。戻す場合はすべての書き込みを止め、更新前のコピーと対応する秘密情報を使います。更新後の書き込みは旧環境に自動で戻りません。

## 1.1.2 ランチャー

新規の場合は、最初の起動前に強い `INITIAL_PASSWORD` を非公開の環境で設定します。ローカル利用では `--host 127.0.0.1` を明示してください。省略すると全インターフェースで待ち受ける場合があります。

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

または、常用する場合はグローバルにインストールします。Bun は信頼したパッケージのライフサイクルスクリプトだけを実行します。信頼を許可する前に、非公開の状態とトレイを準備する `postinstall` の内容を確認してください。

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` はサーバーを起動せずに必要なファイルを検査します。起動後は別のターミナルで `curl -fsS http://127.0.0.1:20128/api/health` を実行し、ゲートウェイとストレージの状態を確認します。どちらも上流への接続テストではありません。停止するには起動したターミナルで `Ctrl+C` を押すか、トレイで **Quit** を選びます。

グローバル版の一覧は `bun pm -g ls`、削除は `bun remove -g @bykitsune/router` です。削除しても保存データは残ります。権限エラーを理由にインストール処理を安易に `sudo` で実行しないでください。

## ソースから実行

既存のソース環境では[稼働中の環境の更新手順](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation)に従い、同じ環境変数で再起動します。`master` は公開版 1.1.2 以降の修正を含む JavaScript 版で、Rust 版とは別です。ソースの更新だけではインストール済みのランチャーやコンテナーは変わりません。

[12月28日時点の `master`](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md) もスキーマ 8、移行台帳 5 のままです。バージョン番号だけでは公開版と区別できないため、更新前後のコミット SHA を控えてください。ソース版の起動環境で `KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1` を指定すると、任意のレジストリ照会と更新通知を停止できます。コンテナーではこの確認を自動で省略します。

以下は **新規のソース環境専用** です（POSIX シェル、Bun）。`next dev` はランチャーの秘密情報生成処理を実行しません。ダッシュボードのログインに必要な 32 文字以上の強い `JWT_SECRET` などを一度だけ生成し、チェックアウトの外にある `kitsune-router.source.env` に保存します。ファイルを公開・コミットしないでください。

チェックアウトのルートで、コミット済みの `bun.lock` を使って依存関係を固定します。CI とソースからのコンテナービルドでは Bun 1.4.5 を使用しています。

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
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
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

本番用には開発サーバーを停止し、同じシェルで次を実行します。ビルド時に運用中の DB を指定したり、チェックアウト内に秘密を含む `.env` や `.env.*` を置いたりしないでください。

```bash
bun run build
HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js
```

スタンドアロン版は作業ディレクトリを変更します。相対パスの `DATA_DIR` では別の空の DB が作られるおそれがあります。外部の環境ファイルはシェルで実行せず、再起動時にも同じファイルを指定します。Bun はエスケープされていない `$NAME` を展開するため、既存の値にドル記号を含む場合は[ソース版の手順](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout)を確認してください。

[初回設定](/ja/getting-started/quick-start/) · [ローカル運用](/ja/deployment/localhost/) · [Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md)
