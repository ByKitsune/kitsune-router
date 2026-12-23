# Kitsune Router

**Your models. Your routes.**

中立、多提供商、本地优先的 AI 网关，由 [ByKitsune](https://bykitsune.com) 维护和赞助。你选择模型、账户和回退顺序；无需 ByKitsune 账户，也不强制使用任何托管 API。推理请求仍会发送到你配置的上游，“本地优先”不代表离线推理。

[English](README.md) · [仓库](https://github.com/ByKitsune/kitsune-router) · [更新日志](CHANGELOG.md) · [迁移指南](docs/MIGRATION.md)

当前源码包含 12 月 12 日核实的客户端版本、更新后的 models.dev 价格和模型能力，以及 GPT-6.3 Astra 的 Codex 与 OpenAI API 路由。[客户端版本](docs/audit/2026-12-12-client-releases.md) · [模型与价格](docs/audit/2026-12-12-modelsdev-refresh.md)

## 2026 年 11 月源码维护记录

[11 月 17 日依赖与运行时审计](docs/audit/2026-11-17-dependency-runtime-audit.md)
记录稳定依赖更新、SQLite/OAuth 资源上限、视频取消与响应完整性、工具流一致性，
以及 Codex 缓存时限支持。客户端发布版本与 SDK/API/签名协议分别核对；
版本头不能授予账户权限，也不能保证账户不会被封禁。该审计记录的是当时的源码状态。
[上游对照审计](docs/audit/2026-11-17-upstream-reconciliation.md)记录分叉历史与实际问题的
选择性修复，包括 STT multipart、模型选择／目录和托盘就绪状态。

## 官方 ByKitsune 提供商

ByKitsune 在提供商列表中作为首要官方提供商突出显示。在 **Providers** 中选择 **Connect ByKitsune**，添加[ByKitsune 密钥页面](https://bykitsune.com/dashboard?tab=keys)的密钥，然后选择 **Fetch Models**。API 基址为 `https://api.bykitsune.com/v1`，使用 Bearer 认证；客户端使用发现的 `bykitsune/<model-id>` 路由。账户和路由顺序仍由你选择。

此集成适用于当前源码。

## 发布状态

**Kitsune Router 1.1.2**。升级前，请停止所有写入进程并完整备份私有 `DATA_DIR`。首次启动会将 SQLite 数据库迁移至[版本 8](docs/MIGRATION.md#schema-8-client-keys-in-usage-records)。容器镜像单独发布，请核对镜像标签。 [GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) · [@bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) · [容器安装](DOCKER.md#run-111)

### 2026 年 11 月发布记录

**1.0.8 已发布到 npm、GitHub Release 和规范 GHCR。** 此版本修复了 SQLite/tray 依赖保留问题；产物标识、验证结果和获取方式以 [发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)为准。GHCR 匿名 pull-grant 观测到 HTTP 401，须与认证读取分开判断；仅凭该响应不能断言 visibility 为 private，也不能推断发布工作流缺少写入权限。

**公开 npm 版本验证：** 在 Node 24.19.0／npm 11.17.0 下，对 registry 中精确的 `@bykitsune/router@1.0.8` 使用一次性脚本批准后完成正常全局安装。随后两次离线 CLI 启动、help/version、密钥与会话持久性、mode 0600 私密文件及清理均通过；未观测到警告、错误或启动时 npm 执行。该结果仅对应已验证环境，具体限制见上方记录。

**1.0.7 历史：** npm、GHCR 和 GitHub Release 已从 `b7f77d07` 发布，但 SQLite/tray 连续使用 `--no-save` 安装会互相移除依赖。观测的离线启动在 runtime 修复期间未能于 30 秒内到达 health；这不证明数据库已发生确定性故障。标签和已发布产物保持不变，详情见上方记录。

**1.0.2 分发历史（当时的读回结果）：**

**1.0.2 容器已发布，匿名拉取待确认，npm 仍受阻。** 源码固定于不可变 `v1.0.2` / `65c8b97d783becab3f1e1210d2ab9ce67992e13b`（9,041 通过、100 跳过、零失败）。恢复已发布 GHCR `1.0.2` 与 `latest`，认证摘要/来源/SPDX 读回及已发布镜像独立 smoke 通过。但 [1.0.2 容器记录](releases/RELEASE_NOTES_v1.0.2.md)显示，当时该软件包仍为 **private**；所有者选择将其设为 Public，尚未确认完成，匿名 grant 为 HTTP 401。npm 因 E403 未发布，用户自行替换 token 也未确认。没有 GitHub Release 1.0.2 或生产部署。包 `@bykitsune/router`、命令 `kitsune-router` 不变；npm 命令仅 npm 发布/读回成功后适用，目前可用源码或获授权的私有容器访问。见 [分发证据](releases/RELEASE_NOTES_v1.0.2.md)。

旧标签均不移动：`v1.0.1` 固定于 `745834026a5a9f55dffce40c0ad01bf3106e8237`，SSH/CI 通过，但 GHCR 门槛在登录/推送前失败，未发布规范 1.0.1 镜像；npm 发布命令失败，原因尚未知，2026-10-27 公开读回为 HTTP 404，未创建 GitHub Release 1.0.1。`v1.0.0` 固定于 `390a65677c06a30084386d2a2adf8b0c48709281`，迁移测试失败后未发布 npm/GHCR。见 [1.0.1 尝试](releases/RELEASE_NOTES_v1.0.1.md) 与 [1.0.2 草案](releases/RELEASE_NOTES_v1.0.2.md)：接续确定性时钟测试和清晰 npm 诊断，不改变生产排序或所有权拒绝策略，也不沿用旧测试数量。0.x 来源保留。

[1.0.2 发布记录](releases/RELEASE_NOTES_v1.0.2.md)记载，当时官方 Cloudflare 项目的文档预览仍使用旧版文档。当前安装步骤见[安装指南](docs/INSTALLATION.md)。

## 安装和启动

启动器和网关均需要 Bun 1.4.4 或更高版本。软件包通过 npm 注册表分发，使用 Bun 安装和运行。

```bash
bunx @bykitsune/router@1.1.2
# 或：
bun add -g @bykitsune/router@1.1.2
kitsune-router
```

源码方式（已确认的规范仓库或现有工作副本，在根目录运行，没有 `app/` 子目录）：

以下生成密钥仅用于**全新源码安装**（POSIX shell 和 Bun）。`next dev` 不经过启动器的自动密钥配置；`JWT_SECRET` 必须为至少 32 字符的强随机值，否则登录失败。升级/迁移必须保留原有有效 `JWT_SECRET`、`API_KEY_SECRET`、`MACHINE_ID_SALT` 和绝对 `DATA_DIR`，先阅读 [迁移](docs/MIGRATION.md)。

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

对外开放前，在私密环境中设置强 `INITIAL_PASSWORD`。打开 `http://localhost:20128/dashboard`，连接你有权使用的提供商，创建/复制网关 API key，然后从当前目录选择模型或创建组合。

启动前审阅 `kitsune-router.source.env`：全新安装使用可写绝对数据路径和私有 API/身份密钥，不使用公开示例值；升级保留旧值。不要提交 `kitsune-router.source.env` 或在日志/issue 输出秘密。

示例配置保存在仓库外，避免被生产构建复制到 standalone 产物。
生产启动和现有配置迁移步骤见[源码安装指南](docs/INSTALLATION.md#source-checkout)。

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

这里的 `KITSUNE_ROUTER_API_KEY` 是客户端保存已签发网关 key 的环境变量，不会自动创建 key。客户端 API 基址为 `http://localhost:20128/v1`。健康检查或模型列表不证明上游账号权限或实时可用性。

## 集成与路由

- 命令是 **`kitsune-router`**，外部工具的新提供商标识是 **`kitsunerouter`**，二者不能混用。
- Codex 使用 `~/.codex/config.toml` 中的 `model_provider = "kitsunerouter"` 和 `[model_providers.kitsunerouter]`，`wire_api = "responses"`。
- Claude Code 的 `ANTHROPIC_BASE_URL` 使用 `http://localhost:20128`，由客户端追加 `/v1/messages`；不要重复添加 `/v1`。
- 编辑器使用 OpenAI-compatible 模式和 `/v1` 基址。优先审阅仪表盘预设，保留已有提供商、代理和 MCP 配置。
- 组合和账户池由你配置，不强制“订阅→低价→免费”的顺序，也不绕过配额、地域限制或服务条款。

详见 [集成示例](docs/INTEGRATIONS.md)、[处理速度](docs/PROCESSING-SPEED.md) 和 [推理预算](docs/REASONING-BUDGETS.md)。

## 安全迁移与持久化

先停止旧网关、托盘以及 MITM/隧道辅助进程，并备份**整个私密数据目录**。未设置 `DATA_DIR` 时，首次启动可发现 `~/.zenrouter` 或 `~/.9router`，验证一致的 SQLite 快照和复制文件后创建 `~/.kitsune-router`；Windows 使用 `%APPDATA%` 下的对应目录。保留源文件，拒绝覆盖已有目标。显式 `DATA_DIR` 始终优先，不会自动搬迁。

除 `db/data.sqlite` 外，还须保留 `secrets.json`、`machine-id`、`auth/` 和 `mitm/`。加密派生常量和现有受信任证书根保持不变；不能为了改名删除密钥或重新生成证书。并非所有提供商凭据都保证静态加密。Docker 在有效 `DATA_DIR` 保留原卷/挂载，默认 `/app/data` 或支持的自定义绝对路径，不用空卷替代。受限 Linux 须先停止备份，再显式指定旧 `DATA_DIR` 原地使用或请求特权审查，不能忽略权限错误。

项目环境变量改为 `KITSUNE_ROUTER_*`，扩展头改为 `x-kitsune-router-*`；无前缀的密钥和 `DATA_DIR` 保持原含义和值。标准 `/v1/*`、`/v1beta/*` 和端口 **20128** 不变；不要求旧命令或旧提供商标识别名。先阅读 [迁移指南](docs/MIGRATION.md)。

## 能力与边界

提供协议转换、多账户/模型回退、用量统计，以及可选 RTK/Headroom 等压缩功能。支持情况取决于具体传输与模型；无法表示的参数或文档可能明确拒绝。没有固定节省比例、无限免费额度或不中断运行的保证。成本估算不是账单；未知价格不等于免费，订阅积分不等于 API 美元费用。

Compose 示例固定使用 Linux amd64 的 `ghcr.io/bykitsune/kitsune-router:1.1.1`。 运行 `docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.1`，使用当前 registry 访问权限查询镜像摘要和平台。 [Docker](DOCKER.md) · [安装](docs/INSTALLATION.md) · [迁移](docs/MIGRATION.md)

**历史 1.0.2 容器记录：** 已发布容器仅面向 **linux/amd64**：`ghcr.io/bykitsune/kitsune-router:1.0.2`，当前须获授权私有访问；匿名拉取需先确认 Public 设置与无认证读回。认证读回及已发布镜像 smoke 已通过，摘要锁定见 [Docker](DOCKER.md)。Docker Hub 仍未验证。原生 Windows/macOS 迁移仍未验证，远程部署须自行配置认证、HTTPS 和代理策略。云同步已移除，不存在默认托管 Kitsune 服务。详见 [安装](docs/INSTALLATION.md)、[运维](docs/OPERATIONS.md)、[架构](docs/ARCHITECTURE.md) 和 [验证记录](docs/CHANGELOG_v1.0.2.md)。

## 致谢与许可证

延续 ZenRouter/9Router 的历史，感谢其作者和贡献者（包括 Joy），以及 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)、[RTK](https://github.com/rtk-ai/rtk)、[Caveman](https://github.com/JuliusBrussee/caveman) 和 [Ponytail](https://github.com/DietrichGebert/ponytail) 的实现和思路。ByKitsune 是现任维护方/赞助方；品牌迁移不替换上游版权声明、历史证据或原始产物来源。MIT 许可证，见 [LICENSE](LICENSE)。
