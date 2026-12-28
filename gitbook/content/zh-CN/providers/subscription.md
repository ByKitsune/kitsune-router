# 订阅与 OAuth 提供商

Kitsune Router 可连接受支持 OAuth/订阅服务以及 API-key、本地兼容服务。“订阅”是连接/计费类别，不是强制的第一优先级。

## 授权前先确认风险

**通过第三方网关使用 Gemini CLI 或 Antigravity OAuth 可能导致 Google 暂停或永久封禁账户。** 两种 OAuth 连接默认关闭。优先使用官方客户端，或在允许的场景使用独立的 Gemini API 密钥。Vertex AI 另有自己的授权流程。

只有服务器管理员明确接受风险后，才能在启动环境中将 `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` 设置为 `gemini-cli`、`antigravity` 或 `antigravity,gemini-cli`，并重启服务。选择会影响对应类型的**所有已保存和新增账户**。从 `DATA_DIR/.env` 导入配置不能代替明确同意。启用不代表 Google 授权，也不能防止封禁。[风险说明与官方政策](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#google-oauth-risk)

Code Assist 登录成功后，仍需分别核对授权范围、Google 确认的项目和许可。第三方模型访问被拒不等于整个账户被封禁，但必须停止这次请求。收到 `insufficient_credits` 也不表示可以自动切换到付费模式。[Google 授权与拒绝原因](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md#google-authorization)

## 连接账户

1. 在 `http://localhost:20128/dashboard` 的 **Providers** 选择有权使用的产品，如 Codex、Claude Code 或 GitHub Copilot。
2. 按官方 OAuth 或设备授权流程登录，核对账户、项目或工作区和实际可用的模型。不要把授权码发给其他人。
3. 在 **Endpoint → API Keys** 复制有效的网关密钥供客户端使用。不要把上游访问令牌或刷新令牌放入工具配置。
4. 先确认一次小请求的结果和用量，再按你的顺序加入[组合](/zh-CN/features/combos/)。

公开 API、编程套餐与 IDE 权限不可混用。本文不保证固定价格、每月额度或通用模型权限；须核实提供商当前条款、地域和自动化许可。路由不创造权限，也不绕过限制。

在 1.1.2 发布后的 `master` 上，可为单个 Claude OAuth 连接勾选 **Edit Connection → Account usage limits → Require Claude usage credits to be off**。只有最新的有效读数明确显示额外用量已关闭，这个账户才可能被选中；读数过期、未知或显示已开启时都会跳过。请在 Claude 端修改计费设置。此选项不会替你关闭额外用量、授予访问权或保证零收费。

## 账户不可用时

- 上游确认凭据已失效或撤销时，重新授权受影响的连接即可，不要删除网关数据。`TOKEN_REFRESH_CAPACITY_EXCEEDED` 表示刷新任务暂时已满，不表示令牌已失效。
- 若提供商要求验证、暂停账户或明确拒绝组织、地域或客户端访问，请停止发送请求，通过官方渠道处理。一次历史成功、重新连接或重新启用开关都不能解除已确认的账户限制。[访问判断](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#provider-access-decisions)
- Claude 明确拒绝共享的 5 小时或每周额度时，同一账户下的其他模型也可能要等到重置。若只是某个模型要求额外付费，不能据此认定整个账户的共享额度已用尽。
- 对 Codex 或 Claude Code，可分别设置 5 小时和每周的[用量阈值](/zh-CN/features/smart-routing/)。价格、速度档位和套餐额度分别核对；[API 等值估算](/zh-CN/features/quota-tracking/)不是订阅账单。

无需 ByKitsune 账户，赞助方不优先；其他 [API 密钥](/zh-CN/providers/cheap/) 或 [免费和本地](/zh-CN/providers/free/) 路由可自由排序。

[迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) 时保留 OAuth 和秘密状态，不保证所有凭据都静态加密。
