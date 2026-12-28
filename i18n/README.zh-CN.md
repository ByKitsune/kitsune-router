# Kitsune Router

**Your models. Your routes.**

Kitsune Router 是本地优先的多提供商 AI 网关，由 [ByKitsune](https://bykitsune.com) 维护和赞助。编辑器和命令行工具连到本地网关，由你选择模型、账户和回退顺序。网关不偏向任何提供商，无需 ByKitsune 账户或购买托管服务。

本地优先不等于离线推理。提示词、工具结果和附件可能发往所选上游。能登录订阅服务不代表有权通过网关转发请求。

[完整中文说明](../README.zh-CN.md) · [English](../README.md) · [仓库](https://github.com/ByKitsune/kitsune-router) · [更新日志](../CHANGELOG.md)

## 发布与安装

**1.1.2 已于 2026 年 12 月 23 日发布。** [GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) · [@bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) · [版本说明](../releases/RELEASE_NOTES_v1.1.2.md)

[12 月 28 日的核对报告](../docs/audit/2026-12-28-upstream-reconciliation.md)介绍了 1.1.2 发布后 JavaScript `master` 的变化。源码仍显示 `1.1.2`，请记录实际使用的提交。下面的启动器不含这些改动，也没有因此发布新版本或部署服务。GHCR 镜像单独发布，请使用自己的访问权限核对标签、平台和摘要，不要把 `latest` 当作特定版本。

### 安装

先用 `bun --version` 确认 **Bun ≥ 1.4.4**。软件包通过 npm 注册表分发，只支持用 Bun 安装和运行。**已有数据时先[停机备份](#迁移与安全)，再安装。** 新安装先在私密环境中设置强 `INITIAL_PASSWORD`。仅限本机访问时，任选一种方式：

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

或全局安装。Bun 只对信任的软件包运行生命周期脚本，授权前先审阅准备私有数据和托盘依赖的 `postinstall`。

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --host 127.0.0.1
```

**从源码运行？** 请按[全新源码安装](../README.zh-CN.md#全新源码安装)或[升级现有源码服务](../README.zh-CN.md#升级现有源码服务)操作，不要混用。仓库根目录用 `bun install --frozen-lockfile`；`next dev` 和 standalone 不会自动生成密钥。全新安装将至少 32 个字符的强随机 `JWT_SECRET` 等配置保存在仓库外的私有 `kitsune-router.source.env` 中，升级则保留原值。详见[源码安装指南](../docs/INSTALLATION.md#source-checkout)。

## 集成

打开 `http://127.0.0.1:20128/dashboard`，连接有权使用的提供商，在 **Endpoint → API Keys** 创建或复制网关密钥。客户端环境变量 `KITSUNE_ROUTER_API_KEY` 保存这把密钥，设置变量不会签发密钥。不要把上游凭据交给客户端。

```bash
curl -fsS http://127.0.0.1:20128/api/health
curl -fsS http://127.0.0.1:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

健康检查不验证上游权限。使用列表中的准确模型 ID 或自己创建的组合替换 `my-route`。启动命令是 **`kitsune-router`**，客户端提供商标识是 **`kitsunerouter`**。将以下设置合并到 Codex 的 `~/.codex/config.toml`，保留其他提供商和工具设置：

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://127.0.0.1:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Claude Code 会追加 `/v1/messages`，所以用 `ANTHROPIC_BASE_URL=http://127.0.0.1:20128`，通过 `ANTHROPIC_AUTH_TOKEN` 提供网关密钥。参阅[中文配置示例](../README.zh-CN.md#集成与路由)和[其他客户端](../docs/INTEGRATIONS.md)。

**Google 账户风险：** 通过第三方网关使用 Gemini CLI 或 Antigravity OAuth 可能导致账户暂停或永久封禁。两者默认关闭，运营者必须在启动环境中[明确接受风险](../docs/audit/2026-12-22-js-router.md#google-oauth-risk)并重启。此选择影响对应的新旧账户，不等于 Google 授权。

## 官方 ByKitsune 提供商

如需使用此可选集成，在当前源码的 **Providers → Connect ByKitsune** 添加[上游密钥](https://bykitsune.com/dashboard?tab=keys)，然后选择 **Fetch Models**。上游使用 `https://api.bykitsune.com/v1` 和 Bearer 认证；客户端仍连接本地网关，选择 `bykitsune/<model-id>`。官方入口不改变你设置的路由顺序。

## 当前源码中的排障示例

- **本地工具没读到配置？** **CLI tools** 修改的是网关主机上的文件。先备份，核对地址后再选该网关签发的密钥。如果客户端在另一台机器上，请在那台机器上手动配置。Pi 可用 **Add all active models** 批量添加模型；Hermes 只修改选中的配置，jcode 默认使用第一个选中的模型。
- **编辑器只发模型名？** 在 **Combos & adapters → Use client model names** 选择 Cursor 或 Claude Code 预设。预览不带提供商前缀的名称对应哪条路由，确认后再创建所选组合。已有名称和别名不会被覆盖，预设也不会改写编辑器配置。
- **同一节点上的模型需要不同协议？** 编辑 OpenAI 兼容节点的自定义聊天模型，在 **Upstream API** 中指定 **Chat Completions** 或 **Responses API**。选择 **Match Chat and Responses clients** 时，Chat 和 Responses 分别沿用自己的协议，其他格式走节点默认协议。选 **Provider default** 可恢复默认值，不必更换地址或密钥。
- **暂时保留某个账户？** 在 **Providers → Edit Connection → Pause routing until** 选择本地未来时间；清空即可提前解除暂停。它不撤回已发送的请求，也不解除禁用、模型冷却或配额上限。
- **流在 HTTP 200 后中断？** 保留 `x-request-id`。若已提前启用请求详情，从 **Console log** 打开 **Usage → Details**，按完整 ID 核对组合路径和各次尝试。请求详情只保留元数据。若上游是否受理尚不明确、已有输出或已计费，网关不会通过回退重发请求。先核对上游记录；收到 `x-should-retry: false` 时不要自动重试。授权或策略拒绝不能靠换账户重试。
- **只查某个密钥的用量？** 在 **Usage → Select API key** 按 `keyId` 筛选保留的请求，不要输入密钥原文。自定义日期范围按网关本地时间计算，含首尾共 1–60 天，最晚到今天。[按密钥查看用量](../docs/OPERATIONS.md#per-key-usage-reports)

更多[源码功能与诊断选项](../README.zh-CN.md#当前源码的路由与排障)不代表已发布的 1.1.2 包具备相同行为。

## 迁移与安全

停止旧网关、托盘、辅助进程和其他写入者，离线备份整个私有 `DATA_DIR`（包括 SQLite、`secrets.json`、`machine-id`、`auth/`、`mitm/`）及外部配置。保留原有 `JWT_SECRET`、`API_KEY_SECRET`、`MACHINE_ID_SALT`、受信任根证书和绝对数据路径。1.1.2 使用 `bun:sqlite`，首次打开旧库时升级至[版本 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records)。用量记录中的密钥改用掩码和稳定标识，旧备份、导出及配置仍可能含明文凭据。

显式 `DATA_DIR` 优先，Docker 保留挂到该路径的原卷（默认 `/app/data`）。未指定路径时可从 `~/.zenrouter` 或 `~/.9router` 验证迁移至 `~/.kitsune-router`（Windows 使用 `%APPDATA%` 下的对应目录），保留源文件，不覆盖已有数据。受限 Linux 无法核实归属时，停机备份后显式指定原路径或请管理员审查权限。项目变量为 `KITSUNE_ROUTER_*`、扩展头为 `x-kitsune-router-*`，`/v1/*` 和端口 20128 不变。[迁移](../docs/MIGRATION.md) · [安装](../docs/INSTALLATION.md) · [Docker](../DOCKER.md) · [运维](../docs/OPERATIONS.md)

升级不会按新价格重算旧费用。如需更新历史估算，先在 **Usage → Update usage estimates** 预览。缺少价格或输入输出明细不等于免费。上游报告的实际费用与按 API 单价估算的美元金额分开显示，后者不是订阅账单。Codex 的已购积分用量另行估算，不计入美元合计。

压缩效果取决于工作负载，没有无限额度、永久免费服务或零停机保证。上游权限、条款和地域限制仍适用；旧云同步已移除，没有默认托管服务。

### 2026 年 11 月发布记录

以下为历史证据，不是当前安装步骤。另见此前的 [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1)、[@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) 和 [ghcr.io/bykitsune/kitsune-router:1.1.1 示例](../DOCKER.md#run-111)。

- **1.0.8** 发布到 npm、GitHub Release 和规范 GHCR，修复 SQLite/tray 依赖保留问题。匿名授权返回 HTTP 401，不能单凭此断定私有状态或缺少写入权限。当时在 Node 24.19.0／npm 11.17.0 下，一次性批准安装脚本后，公开包 `@bykitsune/router@1.0.8` 的全局安装、两次离线启动、help/version、密钥和会话持久性、0600 私有文件及清理均通过，未见警告、错误或启动时执行 npm。[发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)
- **1.0.7** 从 `b7f77d07` 发布到 npm、GHCR 和 GitHub Release。连续使用 `--no-save` 导致 SQLite/tray 依赖互相移除，离线启动在运行时修复期间未能于 30 秒内通过健康检查，不证明数据库一定故障。标签和产物保持不变。
- **1.0.2** 固定于 `65c8b97d`（9,041 通过、100 跳过、零失败）。恢复流程 `40485038668` 发布 GHCR `1.0.2`/`latest`，认证摘要、来源、SPDX 读回及独立镜像冒烟测试通过。当时包为 **private**，所有者选择 Public 但未确认，匿名授权为 HTTP 401。npm 发布为 E403，公开读回为 HTTP 404，令牌替换未确认。没有 GitHub Release 或生产部署。[1.0.2 证据](../releases/RELEASE_NOTES_v1.0.2.md)
- **1.0.1** 固定于 `74583402`，SSH/CI 通过，GHCR 在登录或推送前失败，未发布规范镜像。npm 发布失败原因未知，2026-10-27 公开读回 HTTP 404，未创建 GitHub Release。**1.0.0** 固定于 `390a6567`，迁移测试失败后未发布 npm/GHCR。确定性时钟测试和 npm 诊断不改变生产排序或所有权拒绝策略；旧数量不验证新版，0.x 来源保留。[1.0.1 记录](../releases/RELEASE_NOTES_v1.0.1.md) · [1.0.2 草案](../releases/RELEASE_NOTES_v1.0.2.md)

## 致谢与许可证

感谢 ZenRouter/9Router 作者与贡献者（包括 Joy），以及 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)、[RTK](https://github.com/rtk-ai/rtk)、[Caveman](https://github.com/JuliusBrussee/caveman)、[Ponytail](https://github.com/DietrichGebert/ponytail)。保留上游版权与历史产物来源。MIT，见 [LICENSE](../LICENSE)。
