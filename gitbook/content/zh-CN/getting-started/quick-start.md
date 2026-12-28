# 快速开始

下面用已发布的 [1.1.2 启动器](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2)在本机新建网关，无需 ByKitsune 账户。**已有安装请先停服并备份**：首次升级会把旧数据库迁移到 schema 8，详见[安装与升级](/zh-CN/getting-started/installation/)。

## 启动本地网关

确认 `bun --version` 为 **1.4.4 或更新版本**。在私有环境中设置强 `INITIAL_PASSWORD`，然后运行：

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

## 配置

1. 打开 `http://localhost:20128/dashboard` 并登录。在 **Providers** 连接你有权使用的上游，核对该账户可用的模型。网关不会赠送订阅或额度。
2. 上游 API 密钥或 OAuth 令牌只交给网关。通过第三方网关使用 Gemini CLI 或 Antigravity OAuth 有封号风险，默认关闭，详见[授权说明](/zh-CN/providers/subscription/)。
3. 在 **Endpoint → API Keys** 复制有效的网关密钥，或按需新建。在另一个终端将它安全地保存为客户端环境变量 `KITSUNE_ROUTER_API_KEY`。设置变量本身不会签发密钥。

## 检查连接

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

第一条检查网关和存储。第二条列出可发现的路由；即使没有付费账户，也可能有免凭据模型。复制返回的完整 `id`，不要用显示名称猜测。目录里有某个模型不等于账户一定能调用它。

要验证实际推理，可先创建名为 `my-route` 的[聊天组合](/zh-CN/features/combos/)，或把下面的 `my-route` 换成已启用的聊天模型 ID。**这次请求会发送到上游，可能计费。**

```bash
curl -i http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"model":"my-route","messages":[{"role":"user","content":"请只回答：你好"}]}'
```

检查回复和 [Usage 用量](/zh-CN/features/quota-tracking/)。若中途断开，保留响应头中的 `x-request-id` 并先[排查](/zh-CN/troubleshooting/)，不要直接重发。

如果你运行的是 **1.1.2 发布后的 `master` 源码**，想单独检查某个账户，可以改用 **Providers → Edit Connection**。先保存连接，再在 **Chat Model ID (optional)** 填上游列出的模型 ID，**不加网关路由前缀**。选择 **Test Model** 会向符合条件的这个账户发送一次可能计费的聊天请求，不会换账户。上面的 `curl` 示例和实际客户端则仍需完整路由 ID 或组合名。

OpenAI 兼容客户端的基址为 `http://localhost:20128/v1`。自定义提供商标识是 **`kitsunerouter`**，启动命令是 **`kitsune-router`**。接下来可配置 [Codex CLI](/zh-CN/integration/codex/) 或 [Claude Code](/zh-CN/integration/claude-code/)。
