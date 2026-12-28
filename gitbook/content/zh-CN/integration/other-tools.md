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

## Pi、Hermes Agent 与 jcode

以下是 1.1.2 发布后 `master` 的 **CLI Tools** 设置。**Apply** 修改网关所在机器的配置，先备份；客户端在另一台机器上时使用 **Manual Config**。页面显示的客户端发行版本仅供参考，不会改变请求身份或账户权限。

- **Pi**：选 **Add Model** 或 **Add all active models**，逐项核对文字或图片输入、推理档位映射、上下文和输出上限。按模型 ID 合并到 `~/.pi/agent/models.json`；设置了绝对目录 `PI_CODING_AGENT_DIR` 时使用该目录下的 `models.json`。同一端点可保留原密钥。手动配置中的 `$KITSUNE_ROUTER_API_KEY` 是变量引用，需在 Pi 的环境中设置。用 `/model` 重新加载。
- **Hermes Agent**：在 **Hermes profile** 中选实际运行的配置。默认目录为 `~/.hermes` 或绝对路径 `HERMES_HOME`，已有命名配置位于其 `profiles/<name>/` 下。每次只修改选中的配置。切换网关前先停止 Hermes；不要覆盖其他服务使用的 `OPENAI_API_KEY`。
- **jcode**：选 **Default Model**，再添加 **Additional models**。首选模型作为默认值，也可用 **Set as default** 调整。保存后用 `jcode --provider-profile kitsunerouter` 启动。

## OpenAI Responses 输入计数

在当前源码中，`POST /v1/responses/input_tokens` 只接受受支持的直连 OpenAI API 密钥路由。客户端仍用网关密钥。提交 `model` 和内联文本或文本消息 `input`，可带 `instructions`、函数工具定义、`tool_choice` 和 `parallel_tool_calls`。不要带媒体、托管工具、已存储内容的引用或生成参数。内容会发往上游计数；Codex OAuth、组合和兼容节点不能代替该接口，失败时也不会改为生成回答。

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

## Gemini 短视频

Gemini Developer API 的 Veo 3.1 预览模型已于 2026 年 10 月 22 日退役。当前源码对这些 ID 返回 `410 model_retired`，不自动改用其他模型。若有权使用直连 Gemini API 密钥且接受单独计费，可向 `POST /v1/videos/generations` 提交 JSON，明确指定 `model` 为 `gemini/gemini-omni-1.2-flash`。`prompt` 只接受不超过 8 KiB 的 UTF-8 文本。可选 `duration` 为 3 至 10 的整数秒，`aspect_ratio` 为 `16:9` 或 `9:16`，`resolution` 为 `360p` 或 `720p`。

成功时 `data[0].url` 是完整的内联 MP4 数据地址，不是任务 ID。JSON 响应上限为 6 MiB，解码后的视频上限为 4 MiB。此路由不支持文件、编辑、幂等键或任务轮询，不自动重试。`store: false` 不代表提供商承诺不保留数据。xAI 视频仍是异步任务，查询时需要保留创建任务的连接。
