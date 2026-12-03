# トラブルシューティング

現行 version/SHA、絶対 `DATA_DIR`、正確なルート、秘密を除いたエラーを集めます。改名の不一致で状態削除・全設定置換・秘密公開をしません。

## 起動と移行

**Kitsune Router 1.1.0**. インストール前にリリースタグ、npm のパッケージバージョン、コンテナイメージのタグを確認してください。 [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

- `npm view @bykitsune/router@1.1.0 dist.integrity` で、利用中のレジストリーにあるパッケージの整合性情報を確認できます。
- `docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.0` で、利用中のレジストリー認証を使ってダイジェストと対象プラットフォームを確認できます。
- 古い Node：>=22.19.0。移行は対応 Node/Bun の native SQLite snapshot が必要で、安全でない raw copy はしません。
- 使用中ポート：API/画面は 20128。所有者を調べ正常停止し、広範な `pkill`/`kill -9` を避けます。
- 空の状態：絶対パスと `/app/data` mount を先に確認。明示 `DATA_DIR` は自動移動しません。
- 移行拒否：旧 source/helper を停止し、安全・整合性・所有権・既存 target を確認。lock を盲削除しません。[ガイド](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)。
- 制限 Linux：same-UID 読取不可は本番で fail-closed、テスト分離は non-root 移行の一般許可ではありません。停止・保存後に明示 `DATA_DIR` で移動せず使うか特権レビューを依頼し、permission を無視しません。限定 UID 65534 smoke は一般対応・最終 tag の証明ではありません。

### 1.0.2 のトラブル履歴（現在版の状態ではありません）

1.0.2 の配布結果は[変更履歴](/ja/changelog/)に記録されています。

## クライアント

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

上流 refresh token でなくゲートウェイキー。OpenAI は `/v1`、Claude Code は origin、Codex は TOML `kitsunerouter`/Responses。コマンドは `kitsune-router`、他設定を保持。

404/410 は正確なモデル、429/503 は reset/retry/cancel を確認。非対応文書・制御は明示変更し黙って捨てません。不明費用は無料でなく概算は請求書でありません。ディレクトリ・`.env`・キー・証明書を添付せず、[issue](https://github.com/ByKitsune/kitsune-router/issues) に最小の匿名化再現を記載。[運用](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)。
