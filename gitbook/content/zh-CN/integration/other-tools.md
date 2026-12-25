# 其他工具与 SDK

使用 OpenAI-compatible 客户端、`http://localhost:20128/v1`、已签发网关 key 和实际启用模型/组合。提供商标识为 **`kitsunerouter`**，不是命令 **`kitsune-router`**。

## Python 示例

先在客户端私下设置 `KITSUNE_ROUTER_API_KEY` 和 `KITSUNE_ROUTER_MODEL`，分别保存已签发的网关密钥和 `/v1/models` 返回的完整聊天路由 ID。不要填上游刷新令牌。以下请求可能计费；`max_retries=0` 关闭 SDK 的自动重试，不会关闭网关中配置的回退策略。

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:20128/v1",
    api_key=os.environ["KITSUNE_ROUTER_API_KEY"],
    max_retries=0,
)
response = client.chat.completions.create(
    model=os.environ["KITSUNE_ROUTER_MODEL"],
    messages=[{"role": "user", "content": "Hello"}],
)
print(response.choices[0].message.content)
```

远程连接时换成自己管理的 HTTPS 地址。若工具调用或流中断，先核对请求 ID、工具执行情况和用量，再决定是否重试。[故障排查](/zh-CN/troubleshooting/)

## OpenCode

打开 **CLI Tools → OpenCode** 选择端点、密钥和模型。V1 使用 `provider.kitsunerouter.options`，V2 使用 `providers.kitsunerouter.settings` 和 `package`。按现有文件的格式合并，不要把两套字段混在同一条目中。若 `opencode.json` 与 `opencode.jsonc` 并存，先备份并确定实际使用的文件。

用 `opencode models` 核对注册名称。已创建的 `my-route` 组合在 OpenCode 中写作 `kitsunerouter/my-route`；如果网关 ID 是 `provider/team/model`，则应写成 `kitsunerouter/provider/team/model`，不要丢掉中间的命名空间。[OpenCode 配置示例](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#opencode)

## Gemini 原生计数与嵌入

以下操作针对 **1.1.2 发布后的 `master` 源码**。上游必须为符合条件的 Gemini Developer API 密钥连接，不能据此推断 Gemini CLI OAuth、工作区或 Vertex AI 也支持这些方法。先查询 `/v1beta/models`，核对模型的 `supportedGenerationMethods`。例如，仅在已启用 `gemini-3.8-flash` 且支持计数时调用：

```bash
curl -i http://localhost:20128/v1beta/models/gemini-3.8-flash:countTokens \
  -H "x-goog-api-key: $KITSUNE_ROUTER_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"contents":[{"parts":[{"text":"你好"}]}]}'
```

调用时 `x-goog-api-key` 传的是**网关密钥**。计数会向上游发送内容，但不生成回答。使用 `:embedContent` 或 `:batchEmbedContents` 时另选已启用的嵌入模型；批量请求中 `requests` 必须包含 1 至 100 项，各项模型均须与路径一致。[Gemini 原生路由](https://github.com/ByKitsune/kitsune-router/blob/master/src/app/api/v1beta/models/%5B...path%5D/route.js)

## 图片编辑与远程附件

当前源码中，支持编辑的路由可在 `/v1/images/edits` 接收 JSON 或 `multipart/form-data`。先通过 `/v1/models/image` 核对路由，再确认该模型支持所需的编辑和遮罩参数；能生成图片并不代表能编辑。

需要将远程图片转成内联数据时，每批最多同时下载 3 张、最多引用 16 次，单张最多 10 MiB，解码后合计不超过 32 MiB。同一 URL 在一批内只下载一次，但重复引用仍分别计入次数和字节预算。上游可能有更低限制。提交中断时先核对上游任务和费用，不要自动重新生成。[图片限制](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#image-references) · [完整集成](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
