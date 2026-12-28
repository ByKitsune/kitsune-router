# Kitsune Router

**Your models. Your routes.**

Kitsune Router 是由 [ByKitsune](https://bykitsune.com) 维护和赞助的本地优先 AI 网关，不偏向任何提供商。编辑器和命令行工具都可以用网关密钥连接同一个网关。模型、账户和回退顺序由你决定，无需 ByKitsune 账户，也不强制使用任何托管 API。

“本地优先”不等于离线推理。提示词、工具结果和附件可能会发往所选上游。只连接允许这样使用的账户；能登录订阅服务不代表有权通过网关转发请求。

[English](README.md) · [仓库](https://github.com/ByKitsune/kitsune-router) · [更新日志](CHANGELOG.md) · [迁移指南](docs/MIGRATION.md)

## 发布状态

**1.1.2 已于 2026 年 12 月 23 日发布。** [GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) · [npm 注册表中的 @bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) · [版本说明](releases/RELEASE_NOTES_v1.1.2.md)

- 想使用已发布版本，请按下文[安装和启动](#安装和启动)。**升级前**先停止所有写入进程，完整备份私有 `DATA_DIR` 和配套密钥。1.1.2 首次打开旧数据库时会将其升级至 [SQLite 版本 8](docs/MIGRATION.md#schema-8-client-keys-in-usage-records)。
- 如需 1.1.2 发布后的[路由与排障功能](#当前源码的路由与排障)，请从 JavaScript `master` 启动，记录实际提交。[12 月 28 日的上游问题核对报告](docs/audit/2026-12-28-upstream-reconciliation.md)说明了与 9Router、CLIProxyAPI 相关的修复和适用范围。源码版本号仍为 `1.1.2`，数据库仍用版本 8。已发布的包不含后续改动，也没有因此发布新版本或部署服务。[Rust 实验版](https://github.com/ByKitsune/kitsune-router/tree/rust/gateway)在独立分支。
- [容器镜像](DOCKER.md)单独发布。不能据 npm 或 GitHub 的发布状态推断 GHCR 标签、摘要或匿名拉取权限。

## 安装和启动

启动器、网关和源码开发均需 **Bun 1.4.4 或更高版本**，先运行 `bun --version` 核对。npm 是软件包注册表；不再支持用 Node.js 或 npm 安装、运行网关。CI 和源码容器构建固定使用 Bun 1.4.5。

### 使用已发布的启动器

首次安装前，先在私密环境中设置强 `INITIAL_PASSWORD`。以下两种方式任选一种，均只监听本机。Bun 只为受信任的软件包执行生命周期脚本；全局安装前先审阅启动器的 `postinstall`，它会准备私有数据和托盘依赖。

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

或全局安装，再检查安装文件并启动：

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` 只检查安装结构，不会向提供商发请求。启动后直接[配置网关和客户端](#集成与路由)，无需再从源码启动第二个实例。

### 全新源码安装

**只适用于没有旧数据的新安装。** 如已有服务，请跳到[升级现有源码服务](#升级现有源码服务)。以下使用 POSIX shell，在仓库根目录操作，没有 `app/` 子目录。`next dev` 和直接启动 standalone 都不会运行启动器的密钥生成流程；`JWT_SECRET` 必须是至少 32 个字符的强随机值，否则无法登录。

先将运行时配置写入仓库外的私有文件。若文件已存在，不要覆盖或直接沿用，先核实它属于哪个实例。

```bash
git clone --branch master https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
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
writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
  `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
BUN
```

上一步成功后，私下核对 `kitsune-router.source.env` 中的 `INITIAL_PASSWORD` 和可写的绝对 `DATA_DIR`。不要把文件提交到仓库、复制进构建目录、当作 shell 脚本执行或贴到日志和工单中。在同一终端按仓库的 `bun.lock` 安装依赖并启动开发服务器：

```bash
bun install --frozen-lockfile &&
bun run check:deps &&
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

### 升级现有源码服务

1. 记录原提交、服务账户、启动命令及配置文件位置。排空请求，停止网关、托盘、辅助进程及其他写入者，按[迁移指南](docs/MIGRATION.md)备份整个私有目录。保留原来生效的 `JWT_SECRET`、`API_KEY_SECRET`、`MACHINE_ID_SALT` 和绝对 `DATA_DIR`，不要运行上面的密钥生成步骤。
2. 将运行时配置安全保存在仓库外，不要把私有 `.env*` 或生产数据库交给构建进程。确认当前是干净的 JavaScript `master` 工作副本，且 `origin` 指向规范仓库。在根目录执行以下[仅快进更新](docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation)。构建可能初始化 SQLite，所以单独指定临时数据目录。

```bash
git fetch --no-tags origin refs/heads/master &&
git merge --ff-only --no-overwrite-ignore FETCH_HEAD &&
bun install --frozen-lockfile &&
bun run check:deps &&
build_state="$(mktemp -d /tmp/kitsune-build.XXXXXXXX)" &&
DATA_DIR="$build_state" bun run build
```

3. 构建失败就停下排查，不要强制覆盖分支或启动残缺产物。成功后，用原服务管理器和原环境重启。若是手动启动，将 `kitsune_env` 设为原私有配置文件的绝对路径后运行：

```bash
HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js
```

standalone 会切换工作目录，监听地址和端口从 `HOSTNAME`、`PORT` 读取，不使用启动器参数。相对 `DATA_DIR` 可能让服务打开空库。重启后检查登录、账户、模型列表和用量；经授权再发送一个简短请求，可能产生费用。更新工作副本不会替换全局启动器、容器或正在运行的进程。详见[源码安装指南](docs/INSTALLATION.md#source-checkout)。

## 集成与路由

在 `http://127.0.0.1:20128/dashboard` 连接有权使用的上游，在 **Endpoint → API Keys** 创建或复制**网关密钥**。将它安全地传给客户端进程的 `KITSUNE_ROUTER_API_KEY`；设置此变量不会自动签发密钥。不要把上游 API 密钥、OAuth 刷新令牌或服务端 `API_KEY_SECRET` 交给客户端。

**Google 账户风险：** 通过第三方网关使用 Gemini CLI 或 Antigravity OAuth，可能导致账户暂停或永久封禁。两者默认关闭，须由运营者在启动环境中[明确接受风险](docs/audit/2026-12-22-js-router.md#google-oauth-risk)并重启；选择对该配置下的新旧账户都生效，不代表 Google 已授权。Gemini API 密钥和 Vertex AI 使用各自的授权方式。

```bash
curl -fsS http://127.0.0.1:20128/api/health
curl -fsS http://127.0.0.1:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

健康检查反映网关和存储状态，模型列表也不能证明实时额度或权限。按提供商、服务类型和实际模型 ID 选路；例如 `cx/gpt-6.3-astra` 和 `openai/gpt-6.3-astra` 分别需要 Codex 和 OpenAI API 访问权限。也可创建自己的组合。下文的 `my-route` 不是内置模型，请换成实际支持目标协议的路由。

- 启动命令是 **`kitsune-router`**，外部工具的提供商标识是 **`kitsunerouter`**。编辑器使用 OpenAI 兼容模式和 `http://127.0.0.1:20128/v1`。先备份现有配置，审阅仪表盘预设，保留其他提供商、代理和 MCP 设置。
- **Codex CLI**：将下面的设置合并到 `~/.codex/config.toml`（如指定了 `CODEX_HOME`，使用其中的 `config.toml`），不要覆盖整个文件。

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://127.0.0.1:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

- **Claude Code** 会自行追加 `/v1/messages`，基址不要再加 `/v1`。在没有其他上游凭据或自定义认证头冲突的配置中运行：

```bash
ANTHROPIC_BASE_URL="http://127.0.0.1:20128" \
ANTHROPIC_AUTH_TOKEN="$KITSUNE_ROUTER_API_KEY" \
claude --model my-route
```

组合和账户池由你配置，不强制“订阅→低价→免费”的顺序，也不绕过配额、地域限制或服务条款。详见[集成示例](docs/INTEGRATIONS.md)、[处理速度](docs/PROCESSING-SPEED.md)和[推理预算](docs/REASONING-BUDGETS.md)。

## 官方 ByKitsune 提供商

若选择 ByKitsune，在 **Providers → Connect ByKitsune** 中添加[上游密钥](https://bykitsune.com/dashboard?tab=keys)，再点 **Fetch Models**。当前源码中的这一集成使用 `https://api.bykitsune.com/v1` 和 Bearer 认证。客户端仍连接本地网关，用网关密钥请求列表中的 `bykitsune/<model-id>`。官方入口的显示位置不决定路由优先级。

## 安全迁移与持久化

先停止旧网关、托盘以及 MITM/隧道辅助进程，并备份**整个私密数据目录**。未设置 `DATA_DIR` 时，首次启动可发现 `~/.zenrouter` 或 `~/.9router`，验证一致的 SQLite 快照和复制文件后创建 `~/.kitsune-router`；Windows 使用 `%APPDATA%` 下的对应目录。保留源文件，拒绝覆盖已有目标。显式 `DATA_DIR` 始终优先，不会自动搬迁。

除 `db/data.sqlite` 外，还须保留 `secrets.json`、`machine-id`、`auth/`、`mitm/` 以及单独存放的服务配置。不要只复制正在写入的数据库文件，也不要为了改名替换加密盐或受信任的根证书。受限 Linux 若无法验证进程归属，先停机备份，再显式指定原 `DATA_DIR` 就地使用，或请管理员审查权限。原生 Windows/macOS 的目录迁移仍待验证。

网关只使用 Bun 内置的 `bun:sqlite`。旧库升级前须有足够空间生成并验证回滚快照；校验失败时先排查，不要手改版本号。版本 8 让用量记录按稳定标识和掩码区分客户端密钥，但这不是数据库加密或安全擦除。旧备份、导出和配置仍可能含完整凭据。升级后在 **Usage → Usage by API Key** 核对统计。回滚时停掉所有写入者，用升级前的副本和匹配的密钥恢复，不能让旧程序直接打开升级后的库。

项目环境变量改为 `KITSUNE_ROUTER_*`，扩展头改为 `x-kitsune-router-*`；无前缀的密钥和 `DATA_DIR` 保持原含义和值。标准 `/v1/*`、`/v1beta/*` 和端口 **20128** 不变；不要求旧命令或旧提供商标识别名。先阅读 [迁移指南](docs/MIGRATION.md)。

Docker 升级时将原卷挂到实际的 `DATA_DIR`（默认 `/app/data`，也可用支持的绝对路径）。仓库的 [Compose 文件](docker-compose.yml)使用可变的 `latest` 标签，不等同于 1.1.2。先用有权访问 GHCR 的账户执行 `docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.2`；只有确认标签存在、平台匹配后才按返回的摘要固定镜像。远程访问需配置认证、HTTPS、防火墙和可信代理。[Docker](DOCKER.md) · [安装](docs/INSTALLATION.md) · [运维](docs/OPERATIONS.md)

## 能力与边界

网关会转换协议，在允许重试时按配置切换账户或模型。1.1.2 已支持限制每个模型的账户尝试次数及发起新尝试的时限。当前源码中的入口是 **Settings → Routing Strategy → Chat attempt limits**。时限不会中断已开始的流。Codex 和 Claude Code 还可分别设置 5 小时及每周用量上限。上游数据可能延迟，这不是硬性消费上限。[账户与配额](docs/OPERATIONS.md#limit-retries-and-reserve-account-quota)

**成本估算不是账单。** 例如，上游只报告总共 72 个 token，未区分输入和输出时，不能按两种不同的单价推算总费用。已知部分的小计不是完整总额，未知不等于免费。上游报告的实际费用、按公开 API 单价估算的美元金额和订阅积分分开记录。Codex 的已购积分用量估算不计入美元合计，也不能据此推断套餐还剩多少额度。

升级不会按今天的价格重算已有费用。若需更新历史估算，在 **Usage → Update usage estimates** 选择时段，先点 **Preview changes**，核对后再确认。Codex 和 Claude Code 的 API 等价估算需另行勾选。[价格与历史用量](docs/audit/2026-12-22-price-history.md)

### 当前源码的路由与排障

以下示例以 **1.1.2 发布后的 `master`** 为准。已发布的 1.1.2 包不一定具备相同功能。

- **配置本地工具**：**CLI tools** 修改的是网关所在机器的配置文件，不是打开仪表盘的电脑。先备份并核对目标地址，只有同一目标才可沿用已保存的密钥。客户端在另一台机器上时，请在那台机器上手动配置。预览里的变量名不是密钥，客户端版本信息也不代表可以冒用其他客户端的身份。
- **选择模型和配置文件**：在 Pi Coding Agent 中可用 **Add all active models** 批量添加模型，再逐个调整输入类型、推理级别和 token 上限。Hermes Agent 一次只修改选中的默认或具名配置；jcode 可选多个模型，第一个为默认模型。
- **让编辑器沿用原模型名**：如果 Cursor 或 Claude Code 发送的模型名没有提供商前缀，在 **Combos & adapters → Use client model names** 选择 **Cursor presets** 或 **Claude Code presets**。逐项核对名称和目标路由，只勾选需要创建的组合。已有名称和别名会跳过。这个操作不会修改编辑器配置或授予模型访问权。
- **为单个模型指定上游协议**：在 OpenAI 兼容节点的自定义聊天模型中，将 **Upstream API** 设为 **Chat Completions** 或 **Responses API**。若上游两者都支持，选 **Match Chat and Responses clients** 可让这两类请求分别沿用原协议，其他格式仍按节点默认设置处理。选 **Provider default** 可撤销覆盖。该设置不更改节点地址、凭据或其他模型。
- **按密钥查用量**：在 **Usage → Select API key** 选择已配置的 `keyId`，不要把密钥原文填进筛选条件。自定义时段按网关所在时区计算，含首尾共 1–60 天，最晚到今天。[按密钥统计的用量](docs/OPERATIONS.md#per-key-usage-reports)只来自仍保留的请求，不能从旧的每日总数反推。
- **临时保留一个账户**：在 **Providers → Edit Connection → Pause routing until** 选择浏览器本地时区的未来时间。暂停只影响后续选路，不会撤回已提交的请求。清空时间可提前解除暂停，但不会解除禁用、冷却、访问限制或配额上限。
- **按组合跳过压缩**：例如，为需要严格结构化输出的组合跳过 Caveman 和 Ponytail，其他组合仍可使用它们。内外层组合的排除规则都生效，不能借此启用已关闭的功能。使用外部压缩服务前确认接收方可信，它可能收到提示词和工具结果。[Token Saver](docs/OPERATIONS.md#token-saver-scope)
- **编辑图片**：只有支持编辑的目标才能使用 `/v1/images/edits`，按目标能力提交 JSON 或 multipart。以 Antigravity 的参考图为例，每批最多 16 张、单张解码后不超过 10 MiB、合计不超过 32 MiB，最多同时下载 3 张。同一远程 URL 在一批中只下载一次，重复出现仍占数量和大小配额。[图片限制](docs/OPERATIONS.md#image-references)
- **追查中断的请求**：先启用请求详情记录。保留响应中的 `x-request-id`，从 **Console log** 进入 **Usage → Details**，按完整 ID 区分大小写搜索；早期失败可能需要取消“仅非零 token”筛选。核对组合路径、各次尝试和上游状态。详情记录的是元数据，不能恢复原提示词，也不能补录之前的请求。[排障步骤](docs/OPERATIONS.md#trace-a-failed-request)

`KITSUNE_ROUTER_REQUEST_TIMING=1` 可记录请求准备及等待上游响应头的耗时，不代表首个 token 的到达时间。`KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS=1` 让新写入的请求日志文件省略敏感头和内部控制头的名称，不改变网络请求或清理旧文件。仅在所有客户端都可以看到提供商、模型和组合名称时才启用 `KITSUNE_ROUTER_ROUTE_HEADERS=1`；该选项默认关闭。见[环境变量说明](.env.example)。

HTTP 200 不保证流已完整结束。上游是否受理尚不明确、已产生输出或费用，或客户端已取消时，网关不会再换账户或模型重发请求。若工具可能已执行，先核对工具状态、用量和上游记录。客户端收到 `x-should-retry: false` 时也不要自动重试。

例如，若已确认整个可用账户池都耗尽额度，且最早重置时间距现在超过 5 分钟，Chat、Responses 和 Messages 会返回 HTTP 429，附带 `x-should-retry: false`，不附 `Retry-After`。普通的短期限流或证据不足的情况不能一概而论。凭据检查不能证明模型可用，实际模型测试可能计费；遇到授权或策略拒绝时，按[提供商的处理要求](docs/OPERATIONS.md#provider-access-decisions)处理，不要换账户或代理重试。

具体能力取决于传输协议与模型；无法表示的参数或文档可能被明确拒绝。RTK、Headroom 等功能的节省量因请求而异，没有固定节省比例、无限免费额度或不中断运行的保证。旧云同步已移除，没有默认托管的 Kitsune 服务。详见[架构](docs/ARCHITECTURE.md)。

## 2026 年 11 月源码维护记录

[11 月 17 日依赖与运行时审计](docs/audit/2026-11-17-dependency-runtime-audit.md)记录稳定依赖更新、SQLite/OAuth 资源上限、视频取消与响应完整性、工具流一致性，以及 Codex 缓存时限支持。客户端发布版本与 SDK/API/签名协议分别核对；版本头不能授予账户权限，也不能保证账户不会被封禁。[上游对照审计](docs/audit/2026-11-17-upstream-reconciliation.md)记录分叉历史与实际问题的选择性修复，包括 STT multipart、模型选择与目录、托盘就绪状态。

后续 12 月 12 日核对了[客户端版本](docs/audit/2026-12-12-client-releases.md)、[models.dev 价格和模型能力](docs/audit/2026-12-12-modelsdev-refresh.md)，以及 GPT-6.3 Astra 的 Codex 与 OpenAI API 路由。这些记录反映各自审计时的状态。

### 2026 年 11 月发布记录

以下是旧版本的分发证据，不是当前安装命令或运行时要求。[1.1.1 容器示例](DOCKER.md#run-111)中的固定标签同样只对应那个版本。

**1.0.8 已发布到 npm、GitHub Release 和规范 GHCR。** 此版本修复了 SQLite/tray 依赖保留问题；产物标识、验证结果和获取方式以[发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)为准。GHCR 匿名 pull-grant 观测到 HTTP 401，须与认证读取分开判断；仅凭该响应不能断言 visibility 为 private，也不能推断发布工作流缺少写入权限。

**公开 npm 版本验证：** 在 Node 24.19.0／npm 11.17.0 下，对 registry 中精确的 `@bykitsune/router@1.0.8` 使用一次性脚本批准后完成正常全局安装。随后两次离线 CLI 启动、help/version、密钥与会话持久性、mode 0600 私密文件及清理均通过；未观测到警告、错误或启动时 npm 执行。该结果仅对应已验证环境，具体限制见上方记录。

**1.0.7 历史：** npm、GHCR 和 GitHub Release 已从 `b7f77d07` 发布，但 SQLite/tray 连续使用 `--no-save` 安装会互相移除依赖。观测的离线启动在 runtime 修复期间未能于 30 秒内到达 health；这不证明数据库已发生确定性故障。标签和已发布产物保持不变，详情见上方记录。

**1.0.2 分发历史（当时的读回结果）：** 源码固定于不可变 `v1.0.2` / `65c8b97d783becab3f1e1210d2ab9ce67992e13b`（9,041 通过、100 跳过、零失败）。恢复流程发布了 GHCR `1.0.2` 与 `latest`，认证摘要、来源、SPDX 读回及已发布镜像独立冒烟测试通过。当时 `ghcr.io/bykitsune/kitsune-router:1.0.2` 仅面向 **linux/amd64**，只验证了获授权的私有访问。[1.0.2 容器记录](releases/RELEASE_NOTES_v1.0.2.md)显示软件包仍为 **private**；所有者选择 Public 但尚未确认完成，匿名授权返回 HTTP 401。Docker Hub 未验证。npm 因 E403 未发布，用户自行替换令牌也未确认。没有 GitHub Release 1.0.2 或生产部署，当时官方 Cloudflare 项目的文档预览仍使用旧版文档。[分发证据](releases/RELEASE_NOTES_v1.0.2.md) · [验证记录](docs/CHANGELOG_v1.0.2.md)

旧标签均不移动：`v1.0.1` 固定于 `745834026a5a9f55dffce40c0ad01bf3106e8237`，SSH/CI 通过，但 GHCR 门槛在登录/推送前失败，未发布规范 1.0.1 镜像；npm 发布命令失败，原因尚未知，2026-10-27 公开读回为 HTTP 404，未创建 GitHub Release 1.0.1。`v1.0.0` 固定于 `390a65677c06a30084386d2a2adf8b0c48709281`，迁移测试失败后未发布 npm/GHCR。见 [1.0.1 尝试](releases/RELEASE_NOTES_v1.0.1.md) 与 [1.0.2 草案](releases/RELEASE_NOTES_v1.0.2.md)：接续确定性时钟测试和清晰 npm 诊断，不改变生产排序或所有权拒绝策略，也不沿用旧测试数量。0.x 来源保留。

## 致谢与许可证

延续 ZenRouter/9Router 的历史，感谢其作者和贡献者（包括 Joy），以及 [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI)、[RTK](https://github.com/rtk-ai/rtk)、[Caveman](https://github.com/JuliusBrussee/caveman) 和 [Ponytail](https://github.com/DietrichGebert/ponytail) 的实现和思路。ByKitsune 是现任维护方/赞助方；品牌迁移不替换上游版权声明、历史证据或原始产物来源。MIT 许可证，见 [LICENSE](LICENSE)。
