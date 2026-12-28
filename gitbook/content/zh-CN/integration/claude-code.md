# Claude Code 集成

按[快速开始](/zh-CN/getting-started/quick-start/)启动网关，选择支持 Messages 的路由，并在客户端环境变量 `KITSUNE_ROUTER_API_KEY` 中保存已签发的网关密钥。`my-route` 是需要自行创建的[组合](/zh-CN/features/combos/)，也可以换成完整模型 ID。

## 配置客户端

Claude Code 自行追加 `/v1/messages`，基址应使用**不带 `/v1` 的源站**：

```bash
export ANTHROPIC_BASE_URL="http://localhost:20128"
export ANTHROPIC_AUTH_TOKEN="$KITSUNE_ROUTER_API_KEY"
claude --model my-route
```

测试时只在当前会话设置以上变量，不要填上游刷新令牌。若自己的 HTTPS 反向代理将网关挂载在 `/team`，基址应为 `https://router.example.com/team`，最终请求是 `/team/v1/messages`。保留代理前缀，不要再加 `/v1`。

## 选择正确的配置文件和模型

- 仪表盘将设置合并到 `~/.claude/settings.json` 的 `env` 对象中。先备份再应用。若使用 `CLAUDE_CONFIG_DIR`，Claude Code 和本机网关进程要指向同一个绝对目录。已有其他服务的 API 密钥或自定义请求头时，请使用独立配置目录，避免把凭据发往错误的端点。Claude Desktop 使用另一套配置。
- 支持网关模型发现的 Claude Code 版本可设置 `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1`。`/model` 仅展示 ID 中含 `claude` 或 `anthropic` 的路由；即使 `/v1/models` 已列出 `my-route`，也可能需要用 `claude --model my-route` 直接选择。
- `GET /api/health` 不验证工具、文档或账户权限。先用非敏感短消息测试，再试一次只读工具调用。若返回 `unsupported_parameter`，按错误指出的参数或内容块检查目标能力，不要把工具结果或文档静默删掉后重试。
- 若 Claude Code 显示的上下文估算与最终用量不同，先看 `POST /v1/messages/count_tokens` 的响应头。1.1.2 发布后的 `master` 返回 `x-kitsune-router-token-count: local-text-estimate`，表示网关在本地估算文本和工具结构，没有调用上游。这个值不能预测图片费用、缓存命中或实际账单。

[完整集成与客户端验证](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#claude-code) · [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
