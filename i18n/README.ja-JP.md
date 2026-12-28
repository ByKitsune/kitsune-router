# Kitsune Router

**Your models. Your routes.**

Kitsune Router は、[ByKitsune](https://bykitsune.com) が保守・支援するローカルファーストの AI ゲートウェイです。エディターや CLI の接続先を一つにまとめ、使うモデルとアカウント、フォールバックの順序を自分で選べます。特定のプロバイダーには依存せず、ByKitsune アカウントの作成やホスト型 API の購入は不要です。

ローカルで動くのはゲートウェイです。推論がオフラインで完結するわけではなく、プロンプトやツールの実行結果、添付ファイルが選択したプロバイダーに送られることがあります。契約先にログインできても、ゲートウェイ経由の利用が認められているとは限りません。

[English](../README.md) · [リポジトリ](https://github.com/ByKitsune/kitsune-router) · [変更履歴](../CHANGELOG.md) · [移行](../docs/MIGRATION.md)

## リリース状況とインストール

**Kitsune Router 1.1.2** は [GitHub](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) と [npm レジストリ](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) で公開済みです。インストール・実行には **Bun 1.4.4 以上**が必要です。`bun --version` で確認してください。Node.js と npm を使う手順はサポートしていません。

[12月28日の調査報告](../docs/audit/2026-12-28-upstream-reconciliation.md)は、1.1.2 公開後の JavaScript 版 `master` を対象としています。バージョン表示は同じ `1.1.2` ですが、公開済みのパッケージにその後の変更は含まれません。新たなリリースやデプロイではありません。変更を試す場合はソースから起動し、使用したコミットを記録してください。

**既存環境を更新する場合**は、インストール前にゲートウェイ、補助プロセス、データベースに書き込むツールを停止し、非公開の `DATA_DIR` 全体と外部の秘密情報をバックアップします。[更新手順](../docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation)に従い、新規用の鍵生成処理は実行しないでください。

### インストール

公開版をこの端末からだけ利用するには、次のコマンドで起動します。

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

グローバルにインストールする場合は次の手順を使います。Bun がインストールスクリプトを実行するのは信頼済みのパッケージだけです。許可する前に、非公開データとトレイ用パッケージを準備する `postinstall` の内容を確認してください。

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` は起動せずにサーバーの配布ファイルを確認します。`--host` を省くと外部からも接続できる場合があります。

### ソースから新規に起動する場合

以下は POSIX シェルで開発サーバーを起動する例です。親ディレクトリに既存の `kitsune-router.source.env` がない場所で実行します。`next dev` は CLI と違って秘密情報を生成しません。ダッシュボードへのログインにはランダムな 32 文字以上の `JWT_SECRET` が必要です。作成したファイルはリポジトリの外で非公開のまま保管し、再起動時にも使います。

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# リポジトリやビルド成果物に秘密情報を含めない。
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
  if (error.code !== "EEXIST") throw error; // 既存ファイルは上書きしない。
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

[本番用の手順](../docs/INSTALLATION.md#source-checkout)では秘密情報を含めずに `bun run build` を実行し、`HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js` で起動します。サーバーが作業ディレクトリを変更するため、`DATA_DIR` には絶対パスを指定します。

## 連携

1. 公開前に強い `INITIAL_PASSWORD` を設定します。`http://localhost:20128/dashboard` を開き、**Providers** で利用権のあるアカウントを接続します。
2. **Gemini CLI または Antigravity の OAuth を第三者のゲートウェイ経由で使うと、Google がアカウントを一時停止または永久に利用停止にする可能性があります。** どちらも既定では無効で、[運用者が起動環境で明示的にリスクを受け入れ](../docs/audit/2026-12-22-js-router.md#google-oauth-risk)、再起動する必要があります。この設定は選択した方式の既存・新規アカウントすべてに適用されますが、Google の許可に代わるものではありません。
3. **Endpoint → API Keys** で発行済みの**ゲートウェイキー**をコピーするか、新しく作成します。クライアントの `KITSUNE_ROUTER_API_KEY` に設定するのはこのキーです。上流の API キーや OAuth トークンは渡しません。
4. ベース URL を `http://localhost:20128/v1` に設定し、認証付きの `GET /v1/models` から正確なモデル ID を選びます。`/api/health` ではモデルの利用権までは確認できません。実際のモデルテストには料金がかかる場合があります。

実行コマンドは **`kitsune-router`**、クライアント側のプロバイダー識別子は **`kitsunerouter`** です。Codex の `~/.codex/config.toml` の例：

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

`my-route` は組み込みモデルではありません。同名のコンボを作成するか、有効なモデル ID に置き換えてください。環境変数を設定するだけではキーは発行されません。Claude Code には `ANTHROPIC_BASE_URL=http://localhost:20128` を指定し、`ANTHROPIC_AUTH_TOKEN` にゲートウェイキーを設定します。`/v1/messages` は自動で付加されます。既存の設定を残し、変更点を確認してください。[連携例](../docs/INTEGRATIONS.md)

## 公式 ByKitsune プロバイダー

現在のソースでは ByKitsune が公式プロバイダーとして一覧の先頭に表示されます。表示順は接続やルーティングの優先順位を変えません。利用する場合は **Providers → Connect ByKitsune** で[キー管理画面](https://bykitsune.com/dashboard?tab=keys)のキーを追加し、**Fetch Models** を選択します。ゲートウェイは `https://api.bykitsune.com/v1` に Bearer 認証で接続します。クライアントでは取得した一覧の `bykitsune/<model-id>` を指定してください。

## 1.1.2 公開後の `master` での運用

- **ローカルの設定を編集する：** **CLI tools** が書き換えるのは、ブラウザーを開いた端末ではなくゲートウェイを動かしているマシンのファイルです。事前にバックアップを取り、接続先の URL とキーの発行元を確認します。別の端末で使う場合はその端末で手動設定してください。プレビューの変数名はキーそのものではありません。
- **開発ツールごとにモデルを選ぶ：** Pi では **Add all active models** でまとめて追加し、入力形式や推論レベル、トークン上限をモデルごとに調整できます。Hermes は選択したプロファイルだけを変更します。jcode では最初に選んだモデルが既定になります。
- **エディター側のモデル名をそのまま使う：** プロバイダー名の付かない ID を送る場合は、**Combos & adapters → Use client model names** で Cursor または Claude Code のプリセットを開きます。名前と転送先を確認し、必要な組み合わせだけを選んで作成します。既存の名前やエイリアスは上書きされず、エディターの設定も変わりません。
- **モデルごとに上流の API を指定する：** OpenAI 互換ノードのカスタムチャットモデルでは、**Upstream API** で **Chat Completions** または **Responses API** を指定できます。**Match Chat and Responses clients** なら Chat と Responses はそれぞれの形式で転送し、それ以外はノードの既定値を使います。**Provider default** で個別指定を解除できます。接続先の URL と認証情報は変わりません。
- **アカウントを一時的に外す：** **Providers → Edit Connection → Pause routing until** でブラウザーの現地時刻を使い、将来の日時を指定します。空欄に戻すと早めに解除できます。送信済みの処理は止まりません。無効化、利用上限、プロバイダーによる制限は別々に適用されます。
- **途中で切れた応答を調べる：** 詳細記録が有効だった場合、**Console log** から **Usage → Details** を開き、`x-request-id` を大文字・小文字も含めて完全一致で検索します。[試行履歴とコンボの経路](../docs/OPERATIONS.md#trace-a-failed-request)を確認できます。プロンプトの保管場所ではありません。
- **再送の可否を判断する：** HTTP 200 でもストリームが完了したとは限りません。受理されたか不明な場合や、出力または課金が発生した後は、ゲートウェイは別のアカウントやモデルに切り替えて再送しません。まずプロバイダーの履歴を確認し、`x-should-retry: false` があればクライアント側でも自動再送しないでください。権限やポリシーによる拒否を、別のアカウントで繰り返さないでください。
- **キー別に利用状況を見る：** **Usage → Select API key** で対象の `keyId` を選びます。キー自体は入力しないでください。日付を指定する場合は、ゲートウェイの現地時間で今日までの範囲から、開始日と終了日を含めて 1～60 日間を選べます。[キー別の集計](../docs/OPERATIONS.md#per-key-usage-reports)には保存されているリクエストを使い、過去の日別合計からは推定しません。
- **特定のコンボだけ圧縮を避ける：** [Token Saver の除外ルール](../docs/OPERATIONS.md#token-saver-scope)で対象のコンボと省略する機能を選びます。入れ子のコンボにも適用され、無効な機能を有効にはしません。

## 移行と安全性

更新時は以前の `JWT_SECRET`、`API_KEY_SECRET`、`MACHINE_ID_SALT` と `DATA_DIR` の絶対パスを維持します。`db/data.sqlite` に加えて `secrets.json`、`machine-id`、`auth/`、`mitm/` も保存します。名称変更のために暗号用ソルトや信頼済みルート証明書を交換しないでください。

`DATA_DIR` を明示するとその場所が優先され、移動しません。未指定の場合は停止済みの `~/.zenrouter` または `~/.9router` から `~/.kitsune-router` へ移行できます（Windows は `%APPDATA%` 配下）。SQLite スナップショットの整合性とコピー内容を確認し、元データを残します。既存環境は上書きしません。Linux で所有権の確認ができない場合は、停止・バックアップ後に元の場所を `DATA_DIR` に指定するか、管理者に確認を依頼してください。権限エラーを無視してはいけません。

1.1.2 は `bun:sqlite` と[スキーマ 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records)を使います。更新用スナップショットの空き容量を確保してください。使用履歴ではキーがマスクされますが、設定や古いバックアップに完全な認証情報が残ることがあります。公開後の修正でスキーマは変わりません。

単価を更新しても過去の費用は自動で書き換わりません。変更前に **Usage → Update usage estimates** でプレビューを確認してください。API 単価で米ドルに換算した概算は、プロバイダーが報告した実際の料金やサブスクリプションの請求額とは別です。Codex の購入済みクレジットの推定使用量は米ドルの合計に加算されません。料金不明は無料という意味ではありません。

**Docker：** `ghcr.io/bykitsune/kitsune-router`（`linux/amd64`）のタグ、ダイジェスト、取得権限は別途確認します。npm での公開はイメージの公開や匿名取得を保証しません。同じボリュームを従来の `DATA_DIR`（既定は `/app/data`、変更時は指定した絶対パス）にマウントしてください。リモート接続には認証付き HTTPS を使用します。既定のホスト型サービスはなく、旧クラウド同期は廃止されました。[Docker](../DOCKER.md) · [インストール](../docs/INSTALLATION.md) · [運用](../docs/OPERATIONS.md)

新しい環境変数は `KITSUNE_ROUTER_*`、拡張ヘッダーは `x-kitsune-router-*` です。`/v1/*` とポート 20128 は変わりません。旧コマンド名や旧識別子のエイリアスには依存しないでください。圧縮効果は処理内容によって変わります。固定の削減率、無制限の利用枠、常時稼働は保証しません。プロバイダーの権限・地域制限・利用規約に従ってください。

## 過去の配布記録

**1.1.1：** [GitHub Release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [npm パッケージ](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [当時の Docker 手順](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111) · [日本語の変更履歴](../gitbook/content/ja/changelog.md)

### 2026年11月の配布履歴

- **1.0.8** は npm・GitHub Release・正規 GHCR に公開され、SQLite とトレイの依存関係が維持されるようになりました。[公開確認記録](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)に識別子、検証結果、取得方法があります。認証付きの取得とは別に、匿名取得の権限要求では HTTP 401 が返りました。これだけではパッケージの公開設定や公開ワークフローの書き込み権限は判断できません。
- **当時の npm 版の確認：** Node 24.19.0／npm 11.17.0 で `@bykitsune/router@1.0.8` だけに一度限りのスクリプト実行を許可し、通常のグローバルインストールを確認しました。オフラインでの CLI 起動 2 回、help/version、キー・セッション・権限 0600 の秘密情報の保持、後片付けに成功しました。警告、エラー、起動時の npm 実行は観測されませんでした。現在のインストール手順ではありません。
- **1.0.7** は `b7f77d07` から npm・GHCR・GitHub Release に公開されました。SQLite とトレイを続けて `--no-save` でインストールすると、互いの依存関係が削除されました。オフライン起動時の自動修復中に 30 秒以内にヘルスチェックが成功しなかったものの、恒久的な DB 障害を示す結果ではありません。タグと配布物は変更していません。

### それ以前の公開結果

- **1.0.2** は `65c8b97d` で 9,041 件成功、100 件スキップ、失敗なし。復旧処理 `40485038668` が GHCR `1.0.2` と `latest` を公開し、認証付きでダイジェスト・来歴・SPDX を確認しました。配布イメージの独立した動作確認にも成功しました。当時の設定は非公開のままで、所有者が Public を選んだものの変更完了は未確認でした。匿名取得の権限要求は HTTP 401、npm は E403、公開照会は HTTP 404 でトークン交換も未確認です。GitHub Release の作成も本番デプロイもありませんでした。[1.0.2 の記録](../releases/RELEASE_NOTES_v1.0.2.md)
- **[1.0.1](../releases/RELEASE_NOTES_v1.0.1.md)** は `74583402` で SSH/CI に成功しましたが、ログイン・プッシュ前に GHCR の検査が失敗し、正規イメージは公開されませんでした。npm への公開も原因不明で失敗し、2026-10-27 の公開照会は HTTP 404 でした。GitHub Release も作成されませんでした。**1.0.0**（`390a6567`）は移行テストの失敗後、npm・GHCR に未公開です。旧タグは移動しません。テスト用時計と npm 診断の修正は本番の並び順や所有権の判定を変えていません。旧テスト件数は 1.0.2 の証拠ではなく、0.x の出典も保持しています。

## 謝辞とライセンス

Joy を含む ZenRouter/9Router の作者・貢献者、および [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)、[RTK](https://github.com/rtk-ai/rtk)、[Caveman](https://github.com/JuliusBrussee/caveman)、[Ponytail](https://github.com/DietrichGebert/ponytail) に感謝します。上流の著作権表示と歴史的な出典を保持します。MIT: [LICENSE](../LICENSE)。
