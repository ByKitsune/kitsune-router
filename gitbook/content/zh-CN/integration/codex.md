# Codex CLI 集成

命令为 `kitsune-router`，新提供商标识为 **`kitsunerouter`**。先连接有权使用的上游，创建/复制网关 key。这不会授予 Codex/OpenAI 订阅或所有原生功能。

## 配置

先备份 `~/.codex/config.toml`，再合并以下配置，不要覆盖现有的提供商和代理角色。若设置了 `CODEX_HOME`，请让 Codex 和本机网关进程使用同一目录下的 `config.toml`：

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

先创建 `my-route` 组合，或换成已启用的完整模型 ID。启动 Codex 的进程必须能读取已签发的 `KITSUNE_ROUTER_API_KEY`；`env_key` 只指定变量名，不会创建密钥。若用仪表盘预设保存了静态认证头，请保护配置文件。更换网关地址时重新选择该端点的密钥，不要复制原生登录文件 `auth.json` 或覆盖整个配置目录。

## 检查

1. 按[快速开始](/zh-CN/getting-started/quick-start/)检查 `/api/health` 和认证的 `/v1/models`。Codex 的内置选择器不一定展示网关的自定义路由。即使菜单里没有 `my-route`，也可在创建组合后运行 `codex --model my-route`。
2. 用不含项目秘密的短请求确认客户端访问的是 `/v1/responses`。远程服务使用你管理的 HTTPS `/v1` 基址。若连接中断，先按[请求 ID 排查](/zh-CN/troubleshooting/)，不要重新执行可能已完成的工具操作。
3. 同名模型可能属于不同产品。例如，使用 GPT-6.3 Astra 时，Codex 账户请选择 `cx/gpt-6.3-astra`，OpenAI API 密钥请选择 `openai/gpt-6.3-astra`。两种路由的权限、文档支持和计费可能不同。

推理强度和处理速度是两项设置。显式 `service_tier` 优先于模型名隐含的速度和提供商默认值；`Auto` 不保证按标准档计费。若只想按标准档请求，请选择 **Standard**。订阅用量的 API 等值估算不代表账单。

## 输出上限与上下文压缩

以下行为对应 1.1.2 发布后的 `master`。若 Codex HTTP 生成请求返回 `400 invalid_output_budget`，检查客户端是否用 1 个 token 做探测。显式 `max_output_tokens` 必须是至少 16 的整数；网关不会擅自提高上限，未指定时也不补默认值。此限制不代表金额上限。

支持的 Codex 路由可用 `POST /v1/responses/compact` 压缩历史，只返回一份 JSON，省略 `stream` 或设为 `false`。V2 则继续请求 `/v1/responses`，把唯一的 `compaction_trigger` 放在 `input` 最后。收到含非空 `encrypted_content` 的完整 `compaction` 项之前请保留原历史，之后原样回传该项。提交后不要自动重发；网关不会用普通聊天摘要替代加密状态。

[处理速度](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md) · [完整集成](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#codex-cli) · [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
