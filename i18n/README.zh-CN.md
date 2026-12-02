# Kitsune Router

**Your models. Your routes.**

由 [ByKitsune](https://bykitsune.com) 维护和赞助的中立、多提供商、本地优先 AI 网关。你选择模型、账户与回退顺序；无需 ByKitsune 账户或购买托管服务。请求仍会发送到配置的上游，本地优先不等于离线推理。

[完整中文说明](../README.zh-CN.md) · [English](../README.md) · [仓库](https://github.com/ByKitsune/kitsune-router) · [更新日志](../CHANGELOG.md)

## 官方 ByKitsune 提供商

ByKitsune 在提供商列表中作为首要官方提供商突出显示。在 **Providers** 中选择 **Connect ByKitsune**，添加[ByKitsune 密钥页面](https://bykitsune.com/dashboard?tab=keys)的密钥，然后选择 **Fetch Models**。API 基址为 `https://api.bykitsune.com/v1`，使用 Bearer 认证；客户端使用发现的 `bykitsune/<model-id>` 路由。账户和路由顺序仍由你选择。

此集成适用于当前源码。

## 发布与安装

**1.0.8 已发布到 npm、GitHub Release 和规范 GHCR。** 此版本修复了 SQLite/tray 依赖保留问题；产物标识、验证结果和获取方式以 [发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)为准。GHCR 匿名 pull-grant 观测到 HTTP 401，须与认证读取分开判断；仅凭该响应不能断言 visibility 为 private，也不能推断发布工作流缺少写入权限。

**公开 npm 版本验证：** 在 Node 24.19.0／npm 11.17.0 下，对 registry 中精确的 `@bykitsune/router@1.0.8` 使用一次性脚本批准后完成正常全局安装。随后两次离线 CLI 启动、help/version、密钥与会话持久性、mode 0600 私密文件及清理均通过；未观测到警告、错误或启动时 npm 执行。该结果仅对应已验证环境，具体限制见上方记录。

**1.0.7 历史：** npm、GHCR 和 GitHub Release 已从 `b7f77d07` 发布，但 SQLite/tray 连续使用 `--no-save` 安装会互相移除依赖。观测的离线启动在 runtime 修复期间未能于 30 秒内到达 health；这不证明数据库已发生确定性故障。标签和已发布产物保持不变，详情见上方记录。

**1.0.2 分发历史（当时的读回结果）：**

**1.0.2 容器已私有发布，匿名访问待确认，npm 受阻。** 源码固定于 `65c8b97d`：9,041 通过、100 跳过、零失败。Recovery `40485038668` 已发布 GHCR `1.0.2`/`latest`，认证摘要/来源/SPDX 读回及已发布镜像独立 smoke 通过。包最近读回仍为 **private**：所有者选择 Public 但未确认，匿名 grant HTTP 401。npm 仍为 E403/公开读回 HTTP 404，用户替换 token 未确认。npm 命令仅 npm 发布验证后适用，目前用源码或获授权私有容器访问；无 GitHub Release 或生产部署。见 [1.0.2 证据](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md)。

旧标签不移动：`v1.0.1` 在 `74583402`，SSH/CI 通过，但 GHCR 门槛在登录/推送前失败，未发布规范镜像；npm 发布命令失败，原因未知，2026-10-27 公开读回 HTTP 404，未创建 GitHub Release。`v1.0.0` 在 `390a6567`，迁移测试失败后未发布 npm/GHCR。见 [1.0.1 记录](../releases/RELEASE_NOTES_v1.0.1.md) 与 [1.0.2 草案](../releases/RELEASE_NOTES_v1.0.2.md)。确定性时钟测试和 npm 诊断不改变生产排序或所有权拒绝策略；旧数量不验证新版，0.x 来源保留。

要求 **Node.js >=22.19.0**。以下仅在发布后使用：

```bash
npm install -g @bykitsune/router@1.0.8
kitsune-router
# 或：npx @bykitsune/router@1.0.8
```

源码运行（使用已确认的规范仓库或现有工作副本，在根目录操作）：

以下仅为**全新**安装生成一次私有 `kitsune-router.source.env` 密钥（POSIX shell/Node.js）。`next dev` 不运行启动器密钥生成；缺少至少 32 字符的强 `JWT_SECRET` 会导致登录失败。迁移保留已有有效 `JWT_SECRET`、`API_KEY_SECRET`、`MACHINE_ID_SALT` 和绝对 `DATA_DIR`。审阅文件，仅全新安装替换公开示例值；不提交或输出 `kitsune-router.source.env`。

从源码开发和生产运行请使用 Bun。以下示例采用 Node.js 兼容方式。 [使用 Bun 从源码安装](../docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
node --input-type=module - "$kitsune_env" "$PWD/.data" <<'NODE'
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
NODE
chmod 600 "$kitsune_env"
npm ci
node scripts/check-installed-dependencies.mjs
# Parse env as data; keep --env-file out of Next worker NODE_OPTIONS.
node --env-file="$kitsune_env" -e '
const result = require("node:child_process").spawnSync(process.execPath,
  ["node_modules/next/dist/bin/next", "dev", "--port", "20128", "--hostname", "127.0.0.1"],
  { env: process.env, stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
'
```

对外开放前设置强 `INITIAL_PASSWORD`，打开 `http://localhost:20128/dashboard`，连接有权使用的提供商，创建/复制网关 key。客户端基址为 `http://localhost:20128/v1`，从 `/v1/models` 选择实际模型；`/api/health` 不是上游可用性证明。

## 集成

命令为 **`kitsune-router`**，提供商标识为 **`kitsunerouter`**。Codex 使用 `~/.codex/config.toml`：

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

`my-route` 是须自行创建的组合；环境变量保存已签发的网关 key，不会创建 key。Claude Code 使用 `ANTHROPIC_BASE_URL=http://localhost:20128`，由客户端追加 `/v1/messages`。审阅预设时保留其他工具配置。参阅 [集成](../docs/INTEGRATIONS.md)。

## 迁移与安全

停止旧网关及辅助进程并备份整个目录。默认可将 `~/.zenrouter` 或 `~/.9router` 验证迁移至 `~/.kitsune-router`（Windows 为 `%APPDATA%`）；源文件保留，不覆盖已有目标。显式 `DATA_DIR` 优先。保留 SQLite、`secrets.json`、`machine-id`、`auth/`、`mitm/`，不能仅备份数据库或为改名更换加密盐/受信任根证书。不要假设所有凭据都已静态加密。

项目变量为 `KITSUNE_ROUTER_*`、扩展头为 `x-kitsune-router-*`、新工具标识为 `kitsunerouter`；`/v1/*` 和 20128 不变。Docker 保留原卷在有效 `DATA_DIR`（默认 `/app/data` 或支持的自定义绝对路径），仅 linux/amd64。受限 Linux 先停止备份，再显式指定旧路径原地使用或请求特权审查，不忽略权限错误。参阅 [迁移](../docs/MIGRATION.md)、[安装](../docs/INSTALLATION.md)、[Docker](../DOCKER.md) 与 [运维](../docs/OPERATIONS.md)。

压缩节省因工作负载而异；没有无限额度、永久免费服务或零停机保证。成本估算不是账单，未知不等于免费；账号权限、上游条款和地域限制仍适用。没有默认托管服务，旧云同步已移除。源码及本地产物验证不证明 registry 已发布；见 [验证记录](../releases/RELEASE_NOTES_v1.0.2.md)。

## 致谢与许可证

感谢 ZenRouter/9Router 作者与贡献者（包括 Joy），以及 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)、[RTK](https://github.com/rtk-ai/rtk)、[Caveman](https://github.com/JuliusBrussee/caveman)、[Ponytail](https://github.com/DietrichGebert/ponytail)。保留上游版权与历史产物来源。MIT，见 [LICENSE](../LICENSE)。
