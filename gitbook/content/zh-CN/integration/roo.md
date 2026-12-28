# Roo 集成

先按[快速开始](/zh-CN/getting-started/quick-start/)连接有权使用的提供商，取得网关密钥，再从 `/v1/models` 复制聊天模型 ID。若使用 `my-route`，须先在网关中[创建该组合](/zh-CN/features/combos/)。Kitsune Router 只提供路由和协议转换，不提供上游订阅。

## 选择与 Roo 对应的协议

如果当前 Roo 版本提供 **OpenAI Compatible** 模式，可这样设置：

```text
Base URL: http://localhost:20128/v1
API key: 已签发的 Kitsune Router 网关 key
Model: 准确启用模型 ID 或已创建组合
```

如果按照 **CLI Tools → Roo** 的 **Ollama** 指引配置，请先确认该版本能发送网关要求的认证信息。1.1.2 发布后的 `master` 提供 `POST /v1/api/chat`，没有根路径 `/api/chat` 的别名。若客户端会追加 `/api/chat`，基址填 `http://localhost:20128/v1`。OpenAI 兼容聊天则使用 `/v1/chat/completions`。不要把完整请求路径重复填进基址，也不要为了让扩展连接而关闭网关认证。

Ollama Chat 默认逐行返回 JSON（NDJSON），不是 OpenAI 的 SSE。若客户端只解析单个 JSON 对象，需支持发送 `stream: false`。流式调用请等到 `done: true` 并检查 `done_reason`，中途出现 `error` 时不要执行尚未收齐的工具调用。

## 检查工具调用

1. 在测试工作区发一条短消息，确认实际请求到达网关。若 Roo 在远程扩展主机中运行，`localhost` 指该主机，请改用自己的认证 HTTPS 地址。
2. 只允许一次只读工具调用，核对工具名称、完整参数和返回结果。当前 `master` 会分别处理交错的工具参数；工具调用 ID 必须和对应结果匹配。不要把半截 JSON 当成已完成的调用。
3. 写文件或运行命令前保留人工审批。若流在操作期间断开，先检查工作区和工具记录，再决定是否继续，避免重复执行。不要在 issue 中粘贴密钥或原始项目内容。

[其他工具](/zh-CN/integration/other-tools/) · [故障排查](/zh-CN/troubleshooting/) · [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
