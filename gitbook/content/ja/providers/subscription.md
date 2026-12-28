# サブスクリプション・OAuth プロバイダー

サブスクリプションと [API キー](/ja/providers/cheap/)、[ローカルサービス](/ja/providers/free/)は併用できます。公開 API、コーディングプラン、IDE の利用権は別です。接続前に提供元の規約、地域、自動化の許可を確認してください。ByKitsune アカウントや特定の優先順位は必要ありません。

## Gemini CLI と Antigravity の OAuth

**第三者のゲートウェイ経由でこれらの OAuth を使うと、Google がアカウントを停止したり、永久に利用を禁止したりするおそれがあります。** 有料プランやクライアントのバージョンによって安全が保証されることはありません。

現行の JavaScript 版では両方とも既定で無効です。危険性を理解して受け入れた管理者だけが、対象を起動環境の `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` に `gemini-cli`、`antigravity`、または `antigravity,gemini-cli` として明示し、再起動します。指定した種類の**既存・新規の全アカウント**が対象です。移行してきた `DATA_DIR/.env` は同意として扱われません。Gemini API キーと Vertex AI は別の認証方式です。[リスクと提供元の規約](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#google-oauth-risk)

1.1.2 公開後の `master` では、Code Assist のアクセスが拒否されたら、OAuth の権限、提供元が確認したプロジェクト、ライセンスを個別に調べます。単独の `403` や一時的なモデル一覧の取得失敗だけでは、アカウント停止とは判断できません。提供元による制限が確認された場合、再ログインで解除することはできません。公式の窓口に確認し、別のアカウントやプロキシで拒否を回避しないでください。[Google 認可の確認事項](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md#google-authorization)

## 接続と確認

1. `http://localhost:20128/dashboard` の **Providers** で実際に契約している製品（Codex、Claude Code、Copilot など）を選びます。
2. OAuth またはデバイス認証を完了し、その接続で利用可能なモデルを確認します。クライアントには上流の更新トークンではなく、ゲートウェイで発行したキーを設定します。
3. 接続が選ばれない場合は、再認証の要否、対象のモデル ID、クールダウン、利用枠を確認します。認証情報が失効していたら、その接続だけを再認証してください。アカウント自体に制限がある場合は提供元に確認します。

Codex と Claude Code は、**Edit Connection → Account usage limits** で 5 時間・週間の上限を指定できます。上限に達した場合だけでなく、設定した期間の使用率を確認できない場合も選択から外れます。1.1.2 公開後の `master` では、これとは別に[日時を指定して新規ルーティングを休止](/ja/features/smart-routing/)できます。

### Claude の追加利用を避けたい場合

`master` では Claude OAuth の接続ごとに **Require Claude usage credits to be off** を選べます。この設定を有効にすると、最新の情報で追加利用が無効と明示された場合だけ、その接続が候補になります。追加利用が有効な場合や、情報が古い、または取得できない場合は選ばれません。実際の課金設定は Claude 側で変更してください。この条件を満たしても、第三者経由の利用許可や請求額ゼロは保証されません。

5 時間枠や週間枠の上限に達したことが確認されると、その枠を共有するほかのモデルも待機します。あるモデルの追加利用だけが拒否された場合は、共有枠全体を使い切ったとは限りません。

高速処理では枠を多く消費する場合があります。[使用量](/ja/features/quota-tracking/)で表示する API 換算額は、月額契約の請求額でも残高でもありません。[移行](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)時は OAuth の認証情報と秘密鍵を一緒に保護してください。すべての認証情報が保存時に暗号化されるとは限りません。
