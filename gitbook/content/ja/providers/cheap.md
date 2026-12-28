# API キーと費用の選択

従来の「低価格」カテゴリは文書上の分類で、優先順位や料金保証ではありません。処理内容・能力・現契約で選びます。

1. 提供元の公式手順でキーを取得し、利用条件・地域・対象サービスを確認します。
2. **Providers** で該当するプロバイダーか互換ノードを選び、正しいエンドポイントと上流キーを登録します。
3. 接続ごとにモデルを取得し、チャット・画像・埋め込みなど目的の種類と正確な ID を選びます。公開 API、再販サービス、コーディングプランの ID や価格は同じとは限りません。
4. クライアントには別途発行したゲートウェイキーとモデル ID を設定します。複数のモデルを切り替える場合は、キーではなくモデルを[コンボ](/ja/features/combos/)に追加します。

公開後の `master` では、異なるキーのライブカタログを使い回しません。あるキーで取得できたモデルでも、別の接続で利用できるとは限りません。認証情報の確認と、実際に推論を行うモデルテストは別です。後者は課金されることがあります。

## 互換ノードでモデルごとに API を選ぶ

1.1.2 公開後の `master` では、OpenAI 互換ノードのチャットモデルを編集し、**Upstream API** で **Chat Completions** または **Responses API** を選べます。両方に対応する上流で、クライアントが指定した形式のまま送りたいときは **Match Chat and Responses clients** を選びます。ほかの形式のクライアントにはノードの既定値を使います。

設定を保存してからテストします。変更はそのモデルに限られ、接続先の URL やキーは変わりません。元に戻すには **Provider default** を選びます。ほかの管理者が先に変更したため保存できない場合は、再読み込みして宛先とモデルを確認してください。

## 公式 ByKitsune プロバイダー

現行ソースの **Providers → Connect ByKitsune** から、[キー管理画面](https://bykitsune.com/dashboard?tab=keys)で取得したキーを追加し、**Fetch Models** を選択します。上流のベース URL は `https://api.bykitsune.com/v1`、認証は Bearer です。そのキーで取得した `bykitsune/<model-id>` を使ってください。キー検証には `/models` を使い、失敗時に有料チャットで代替しません。

## Gemini API キーの対象機能

1.1.2 公開後の `master` では `/v1beta/models` の対象モデルの `supportedGenerationMethods` を確認できます。該当する Gemini Developer API キー接続では `:countTokens` を、埋め込みモデルでは `:embedContent` と `:batchEmbedContents` も使えます。バッチは 1～100 件で、全項目を URL で指定したモデルにそろえます。

送信時には、実際に選ばれた接続でそのモデルを使えるかが再確認されます。Gemini CLI の OAuth、ワークスペース契約、Vertex AI に同じ操作が許可されるとは限りません。[OAuth の注意点](/ja/providers/subscription/)

Vertex AI でパートナーモデルを選ぶ場合は、プロジェクト、リージョン、提供元を含むモデル ID と権限を別々に確認します。対象の Claude モデルには Google の OAuth、明示したユーザー認証情報（ADC）またはサービスアカウントが必要です。API キーだけでは利用できません。[Vertex AI の Claude](https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude) · [公開モデルの呼び出し](https://docs.cloud.google.com/gemini/platform/maas/call-open-model-apis) · [提供地域](https://docs.cloud.google.com/gemini/platform/resources/locations)

### 動画生成は別料金です

Gemini Developer API の Veo 3.1 プレビュー 3 種は 2026年10月22日に提供を終了しました。`master` は該当する ID に `410` を返し、有料の別モデルへは切り替えません。

直接の Gemini API キー接続で短い動画を生成する場合は、`POST /v1/videos/generations` の JSON に `model: "gemini/gemini-omni-1.2-flash"` とテキストの `prompt`（最大 8 KiB）を指定します。任意で `duration`（整数で 3～10 秒）、`aspect_ratio`（`16:9` または `9:16`）、`resolution`（`360p` または `720p`）を設定できます。

成功すると `data[0].url` に完成した MP4 のデータ URL が返ります。ジョブのポーリングや編集はできず、結果が不明でも自動再送しないでください。`store: false` は提供元での保存が一切ないという保証ではありません。長さだけでは料金を算出できないため、使用量の内訳と請求を確認します。

## 料金の境界

利用日、エンドポイント、コンテキスト長、キャッシュ、メディア、実際の処理速度の区分によって料金は変わります。以前の「$0.20/1M」のような例を現在の契約に当てはめず、[使用量](/ja/features/quota-tracking/)の見積もりと提供元の請求を照合してください。不明な料金はゼロではありません。圧縮による一定の削減率や請求額の上限は保証されません。ByKitsune からの購入は任意です。

ローカル保存でもすべてのキーが暗号化されるとは限りません。[保存先とバックアップ](/ja/getting-started/installation/)へのアクセスを制限し、公開の設定例や不具合報告にキーを含めないでください。
