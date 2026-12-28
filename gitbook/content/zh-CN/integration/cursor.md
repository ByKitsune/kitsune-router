# Cursor 集成

先区分两种方向：可以让 **Cursor 编辑器作为客户端连接网关**，也可以在网关中把 **Cursor 作为上游**。前一种配置不会为你开通 Cursor 订阅或解锁托管功能。

## 设置

1. [启动网关](/zh-CN/getting-started/quick-start/)，连接有权使用的上游，并为 Cursor 签发单独的网关密钥。
2. 确认当前 Cursor 版本和套餐允许使用自定义 OpenAI 端点。托管服务器发起的请求无法访问你电脑的 `localhost`，请先准备[可从外部安全访问的 HTTPS 入口](/zh-CN/deployment/cloud/)。不要为此公开仪表盘、关闭认证或暴露本地控制接口。
3. 在 **Settings → Models** 中启用 OpenAI API 密钥选项，将基址设为你自己的 HTTPS `/v1` 地址，填写网关密钥，再用 **Add Custom Model** 添加 `/v1/models` 返回的完整路由 ID。界面名称随版本而异。

例如 `https://router.example.com/v1` 只是地址格式，不是托管服务。`http://localhost:20128/v1` 仅适用于确实从网关所在机器发出请求的客户端。先用非敏感短消息验证路由，再分别测试工具和图片。编辑器选择了同名模型，不代表所有功能都经过网关。

## 将 Cursor 作为上游时

当前 `master` 的原生 Cursor 路由会把已声明的工具调用交还给请求客户端。客户端负责审批、执行并按原调用 ID 回传结果；收到 `tool_calls` 不是执行完成。若出现 `unsupported_parameter`，请核对工具选择、输出上限或采样选项。原生路由也不接受 `reasoning_effort`、`enable_thinking` 或 `thinking_budget`；需要这些控制时，请选择明确支持它们的路由。

若上游 HTTP 状态是 `200` 却没有回答，请检查最终错误和[用量记录](/zh-CN/features/quota-tracking/)。Cursor 的 Connect 协议仍可能在响应体中返回拒绝。空回复不表示上游没有处理请求，不要自动重发。

原生 HTTP/2 路径无法满足必需的代理或中继策略时会拒绝连接，不会自行改为直连。请核对网络策略，必要时选择获准的其他路由。[传输与工具边界](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md#cursor-agentservice-input-and-tool-handoff) · [其他工具](/zh-CN/integration/other-tools/) · [故障排查](/zh-CN/troubleshooting/)
