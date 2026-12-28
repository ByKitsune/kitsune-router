# 免费额度与本地选项

部分上游提供有限免费额度、试用、无认证端点或本地兼容服务；这些不代表无限或永久免费的推理。政策和可用性会变，本地推理也有硬件/运营成本。

## 按需配置

1. 查看安装中的提供商与实际模型目录。
2. 核实官方资格、地域、配额和允许用途；无认证不等于无限制。
3. 使用提供商允许的 API 或自建端点，不混用其他产品的凭据和模型 ID。涉及第三方 OAuth 时先查看[账户风险](/zh-CN/providers/subscription/)。
4. 请求已启用的模型，或按需加入[组合](/zh-CN/features/combos/)。若只允许本地推理或不接受付费请求，请检查所有嵌套成员，不要加入远程或收费的后备路由。

Kiro、Qwen、iFlow 与 OpenCode 托管服务是上游产品，不是 Kitsune 的别名。旧模型/套餐列表不保证当前账户权限；不能因改名重写真正的 OpenCode Zen 产品/API 标识。

耗尽额度时遵守重置/重试规则，不通过轮换身份/代理规避限制。没有零成本、永不停止或通用 Claude 访问保证。无需 ByKitsune 账户，你控制顺序和部署。见 [路由](/zh-CN/features/smart-routing/) 与 [用量](/zh-CN/features/quota-tracking/)，未知价格不等于免费。

## 只使用本机的 Ollama

在 **Providers** 添加并启用 **Ollama Local**，核对网关进程实际可访问的服务地址。如果网关在容器中，`localhost` 指容器自身，不一定是宿主机。确认本地服务已安装所需模型，再通过网关查看相应目录：

```bash
curl http://localhost:20128/v1/models/embedding \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

例如，只有实际部署并启用了 `nomic-embed-text` 时，才使用 `ollama-local/nomic-embed-text` 调用 `/v1/embeddings`。保留模型命名空间和标签。目录可以包含手动声明，不会替你安装模型。还要检查外部压缩、搜索和工具设置；选择本地模型并不会自动关闭其他网络请求。

如果客户端使用 **Ollama Chat** 协议，1.1.2 发布后的 `master` 提供 `POST /v1/api/chat`。让自行追加 `/api/chat` 的客户端使用 `http://localhost:20128/v1` 和网关密钥，选择完整的 `ollama-local/…` 聊天路由。这个入口不会自动限定为本机模型；请求是否发往远程仍取决于所选路由。[Roo 配置](/zh-CN/integration/roo/)

## OpenCode

前缀 `oc/` 选择 Free 路由，免费聊天仍要求符合条件的 OpenCode 客户端。仪表盘模型测试是独立对话，不能代替实际的 OpenCode 会话。`ocg/` 使用 Go 订阅，其参考费率表示套餐配额消耗；`opencode-zen/` 是付费 Zen 路由。

2026 年 12 月 3 日，Zen 目录列出了九个文本输入、输出单价均为零的聊天模型。这是当日记录，不是当前承诺。历史目录：[Zen](https://opencode.ai/zen/v1/models) · [Go](https://opencode.ai/zen/go/v1/models)

遇到 `429` 和 `x-should-retry: false` 时停止自动重试。若同时有 `Retry-After`，请等待指定时间后再考虑发起新请求，不要轮换账户或出口重复触发同一限制。
