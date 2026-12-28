# 欢迎使用 Kitsune Router

**Your models. Your routes.** Kitsune Router 是由 [ByKitsune](https://bykitsune.com) 维护和赞助的本地 AI 网关。你可以让多个编程工具共用一个 API 地址，自己选择提供商、账户和回退顺序。无需注册 ByKitsune 账户或购买托管 API。请求仍会发往你配置的上游，本地优先不等于离线推理。

- **第一次使用**：准备 Bun 1.4.4 或更新版本，按[快速开始](/zh-CN/getting-started/quick-start/)在本机启动网关，连接上游并为客户端签发密钥。
- **已有数据**：先停服并备份整个私有数据目录，再按[安装与升级](/zh-CN/getting-started/installation/)迁移到 SQLite schema 8。不要重新生成安装密钥。
- **接入工具**：[Codex CLI](/zh-CN/integration/codex/) 使用 `/v1` 和 Responses；[Claude Code](/zh-CN/integration/claude-code/) 会自行追加 `/v1/messages`。其他客户端见[集成示例](/zh-CN/integration/other-tools/)。
- **核对费用**：给不同工具签发各自的网关密钥。在发布后的 `master` 中，可在 [Usage → Select API key](/zh-CN/features/quota-tracking/) 按日期比较各工具的用量。只需选择密钥，不要把密钥原文粘贴到查询地址中。

## 官方 ByKitsune 提供商

当前源码在提供商列表中突出显示 ByKitsune，但不会自动连接或优先路由。若要使用它，在 **Providers → Connect ByKitsune** 中添加从 [ByKitsune 密钥页面](https://bykitsune.com/dashboard?tab=keys)取得的上游密钥，选择 **Fetch Models** 获取该账户的目录。网关通过 Bearer 认证访问 `https://api.bykitsune.com/v1`；客户端仍使用网关地址、网关密钥和实际列出的 `bykitsune/<model-id>` 路由。

## 发布状态

**1.1.2 已于 2026 年 12 月 23 日发布。** 可查看 [GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) 和 [npm 仓库中的 `@bykitsune/router@1.1.2`](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2)。安装和运行都使用 Bun。[容器镜像](/zh-CN/deployment/cloud/)的标签、摘要和访问权限需单独核实。

[更新日志](/zh-CN/changelog/)区分了正式版与发布后 `master` 上的 JavaScript 源码修复。源码版本号仍为 `1.1.2`；要判断是否包含定时暂停路由、按请求 ID 追踪或 [12 月 28 日的协议与路由改动](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md)，请核对提交 SHA。源码更新不代表已发布新包或已更新你的服务。[Rust alpha](https://github.com/ByKitsune/kitsune-router/tree/rust/gateway) 在独立分支。

| 项目 | 新标识 |
| --- | --- |
| 仓库 | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm 包 | `@bykitsune/router` |
| 命令 | `kitsune-router` |
| 工具提供商标识 | `kitsunerouter` |
| 规范镜像 | `ghcr.io/bykitsune/kitsune-router` |

## 能力与边界

提供兼容协议转换、可配置组合/多账户回退、本地 SQLite 用量与可选压缩。支持情况取决于路由；没有无限额度、固定节省比例或持续可用性保证。估算不是账单，未知价格不等于免费。旧云同步已移除，远程访问须自行部署并设置认证与 HTTPS。

**通过第三方网关使用 Gemini CLI 或 Antigravity OAuth 可能导致 Google 账户暂停或永久封禁。** 两者默认关闭，启用前请阅读[订阅与 OAuth 风险](/zh-CN/providers/subscription/)。

MIT 及上游版权声明保持不变，感谢 ZenRouter/9Router 作者和贡献者，见 [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE)。
