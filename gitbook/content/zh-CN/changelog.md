# 更新日志

## 1.1.2 发布后的源码改动（未发布）

以下是 JavaScript `master` 对照 9Router 和 CLIProxyAPI 的后续修复，**不包含在已发布的 1.1.2 启动器中**。版本号和 SQLite schema 8 均未变化。复现问题时请注明提交 SHA；这些改动不代表发布了新镜像或部署了新服务。

- [路由](/zh-CN/features/smart-routing/)：可将单个连接暂停到指定时间。重试前重新检查账户、代理和尝试预算；遇到明确的访问限制或已受理但交付结果不明的请求，不继续自动转发。
- [工具与媒体](/zh-CN/integration/other-tools/)：修复交错的工具参数、签名和图片归属；支持符合条件的 Gemini API 密钥连接进行原生 token 计数和嵌入。支持编辑的图片路由可接收 JSON 或 multipart 请求。
- [组合](/zh-CN/features/combos/)：组合改名时保留关联设置，可按组合分别跳过指定的 Token Saver 功能。保存时发现其他人已修改配置，请重新加载并核对。
- [诊断](/zh-CN/troubleshooting/)：可用 `x-request-id` 在控制台和用量明细之间追踪一次请求的多次尝试。上游只报告总 token 数时，不把缺失的输入、输出明细当作零。

**2026 年 12 月 28 日，`master` 源码补充（未发布）**：可按密钥和自选日期核对用量，调整组合内的回退顺序，并为兼容节点上的单个聊天模型选择上游 API。新增 Ollama Chat 入口和受支持的 Responses 计数、压缩操作。已退役的 Gemini Developer API Veo 3.1 预览模型不会自动切换到另行收费的 Omni。SQLite 仍为 schema 8、迁移记录版本 5。[变更范围与限制](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md)

[源码变更记录](https://github.com/ByKitsune/kitsune-router/blob/master/CHANGELOG.md#unreleased) · [从源码运行](/zh-CN/getting-started/installation/)

## Kitsune Router 1.1.2 — 2026-12-23

[GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) 于 08:00:10 UTC 发布；npm 仓库可查到 [@bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2)。请用 **Bun >=1.4.4** 安装和运行。GHCR 的发布和访问权限独立核验。

- 首次升级前停止所有写入进程，备份完整私有目录和外部密钥。[SQLite schema 8](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md#schema-8-client-keys-in-usage-records) 用稳定标识和掩码标签代替用量记录里的客户端密钥原文；旧备份和密钥配置仍需保密。
- 可以限制每个模型的聊天尝试次数和发起时间，也可为 Codex、Claude Code 设置用量阈值。模型列表不再因没有活跃账户而展示所有付费路由。[并发与配额审查](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-reliability.md)
- 支持按网关密钥查看用量。按当前价格更新历史估算前可预览，Codex 与 Claude Code 的 API 等值估算需单独选择，不代表订阅账单。[用量与估算](/zh-CN/features/quota-tracking/)
- Gemini CLI 与 Antigravity OAuth 默认关闭。通过第三方网关使用它们可能导致 Google 暂停或永久封禁账户。[风险及启用条件](/zh-CN/providers/subscription/)

通过控制台备份或恢复数据库时，需要有效的登录会话、当前密码和有效的网关 API 密钥。Headroom 的可选组件在独立的 Python 环境中运行，其控制台链接会继续通过 Kitsune 代理访问。兼容性修复保留了 Kiro 的账户专属模型目录、Codex 的工具调用结果以及 Antigravity 报告的令牌用量。[技术更新日志](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.1.2.md)

CLI 工具页面显示经发行方核实的客户端版本。模型目录新增聊天端点和退役通知，并更新了输入、输出和缓存价格。 [客户端版本](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-12-client-releases.md) · [模型和价格](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-12-modelsdev-refresh.md)

12 月 12 日的目录为 Codex 和 OpenAI API 分别新增 GPT-6.3 Astra 路由。依赖更新包括 Next.js 16.5.1 和 Playwright 1.66.0。

## Kitsune Router 1.1.1

新部署到 Cloudflare、Deno 或 Vercel 的中继可以使用 Kitsune 的提供商目录来发送 API 请求和刷新 OAuth 令牌。网关按 HTTP 方法、源和路径为每个目录请求授权。诊断信息会区分中继策略错误和上游响应。

[GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

## Kitsune Router 1.1.0

从源码运行时使用 Bun 及其内置 SQLite。托管中继以流式方式转发上传和响应，并保留提供商的限流信息。OpenCode V1 和 V2 均可选择 Kitsune 作为网关。应用和文档使用 Next.js 16.5。

[GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [`ghcr.io/bykitsune/kitsune-router:1.1.0`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/DOCKER.md)

## 2026 年 11 月 17 日的源码快照

11 月 17 日的源码版本为 **1.0.8**。以下记录对应当时的代码。

- 更新稳定依赖和直接导入声明，为 SQLite 语句缓存、OAuth 刷新与登录记录设置边界，
  保留取消语义并校验完整响应。
- 选择性适配上游的 STT multipart、免密钥 SearXNG 选择、只读 Fal 密钥校验、
  Claude 配额重置自动探测、Qoder 目录可见性、托盘就绪和 Headroom 回环绑定修复。
  Kimi 的实时限制使用账户返回的精确元数据，不统一猜测静态上下文窗口。
- 客户端发布版本与签名协议、SDK/API 身份及账户权限分别核对；不增加反检测或账户限制绕过。

- 媒体请求显式传递账户代理及取消策略；搜索、网页和远程图片读取若无法保留 DNS 固定、私有地址及重定向校验，则拒绝所选代理路由。

来源、回归结果、明确的策略变化和平台／真实账户限制见
[依赖与运行时审计](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-11-17-dependency-runtime-audit.md)及[上游对照审计](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-11-17-upstream-reconciliation.md)。

### 深入稳定性审计

- 现有数据库通过增量 schema 同步适配更新，保留凭据和历史；验证旧 schema 恢复、
  查询计划与备份，并保持并发请求计数和新写入 UTC 时间的一致性。
- 使用 Codex Images 原生 JSON 生成／编辑接口及 `gpt-image-2`。旧图片别名作为
  明确的兼容路由保留，无需批量改写数据库，也不绕过账户权限。
- 为控制台和请求诊断设置边界及敏感信息脱敏，隔离缓慢或故障订阅者；可选元数据
  日志写入 `DATA_DIR/logs`，历史会话的保留仍由运维人员管理。
- 保留跨格式转换中的工具、内容、缓存与用量语义，并加强执行器／OAuth 的取消、
  凭据作用域及重定向拒绝。

[深入稳定性审计](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-11-17-deep-stability-audit.md)
将本次后续阶段、实际 issue 调查及验证，与同日先前结果和已发布产物分别记录。

## Kitsune Router 1.0.8 — 安装器修复

### 准备阶段的集中验证快照

将 SQLite/tray 的精确版本保存为 optional 依赖，并在快速路径之前原子保留同时包含
两者的 runtime 元数据；验证已安装版本，并支持无需构建工具的 N-API 二进制路径。
23 项集中测试包含 12 项新增回归，覆盖真实 npm 的依赖保留与升级，以及无效 manifest 的原样保留，
并非 1.0.8 发行产物的原生启动验证。

发布后的读回采用最多 24 次／571 秒预算的只读重试，不重复发布写入；该路径有
54 项集中测试覆盖。依赖图保持不变，继续使用 Undici **8.12.4**。

以上是准备阶段的集中验证记录，不能替代发布或常规安装候选的实际结果；各渠道的实际发布结果
与可获取性以 [发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)为准。
现有 1.0.7／1.0.6 标签及产物保持不变。

### 精确源码与分发结果确认

不可变标签 `v1.0.8` 的源码为 `1314af7b228e91226be4e8bbc3beff962dd5ae60`。
[手动 CI 42094761177](https://github.com/ByKitsune/kitsune-router/actions/runs/42094761177) 和
[push CI 42094761905](https://github.com/ByKitsune/kitsune-router/actions/runs/42094761905) 均成功；
每次执行覆盖 866 个文件、11,042 项测试通过、99 项显式门控跳过、0 项失败，
并各有 32 项浏览器检查通过、0 次重试。

GitHub Release、npm 和 GHCR 的发布、读回及访问权限须分别确认。当前实际结果及可用的
获取方式以 [发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)为准。
源码 CI 成功本身不证明任一渠道已完成发布或可匿名获取。

### 已发布产物与公开 registry 安装验证

1.0.8 的 [GitHub Release／npm 工作流 42096709552](https://github.com/ByKitsune/kitsune-router/actions/runs/42096709552)
和[规范 GHCR 工作流 42096714778](https://github.com/ByKitsune/kitsune-router/actions/runs/42096714778)均已成功。
不可变标签 `v1.0.8` 与源码 `1314af7b228e91226be4e8bbc3beff962dd5ae60` 保持不变。
公开 npm 原始归档与较早的 CI 候选产物分别核验；完整哈希和验证范围保存在[发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)中。

在 Node **24.19.0**／npm **11.17.0** 下，对公开 registry 的精确版本 `@bykitsune/router@1.0.8`
使用一次性全局安装脚本批准后，完成正常安装。随后两次离线 CLI 启动与 help/version 均通过，
密钥、会话及 mode 0600 私密文件保持有效，并已完成清理；未观测到警告、错误或启动时 npm 执行。
这些结果仅对应已验证环境，不代表所有操作系统或真实上游账户权限均已验证。

GHCR 的发布验证与匿名获取是独立检查。匿名 pull-grant 观测到 HTTP 401，但该响应本身不证明
visibility 为 private，也不证明发布处理缺少写入权限；实际访问条件请以上方记录为准。

## Kitsune Router 1.0.7 — 2026-11-05 发布门槛修复准备

发布工作流安装与锁定 Playwright 版本匹配的 Chromium，并要求发布前通过浏览器检查。
原生 SQLite 测试 fixture 的执行预算为 30 秒；此调整仅限测试工具，不改变生产迁移行为。

依赖图保持不变，继续使用 Undici **8.12.4**。GitHub Release、npm 和 GHCR 各渠道的
实际发布结果与可获取性以 [发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)为准。
本次准备不表示发布已经完成，也不修改现有 1.0.6 标签或历史产物记录。

**发布后的结果与已知问题：** 1.0.7 已从不可变源码 `b7f77d07` 发布到 npm、GHCR 和 GitHub Release。现已发现顺序执行 `--no-save` 安装会使 SQLite/tray 相互裁剪。受限离线 CLI 在静默的同步自修复中进行了 4 次 npm `ENETUNREACH` 重试，30 秒内未达到 health；未观察到最终驱动选择，也没有启用 SQL.js 作为验证前提。因此，这一观测不能证明永久性数据库故障。实际结果与后续修复准备分别记录在 [发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)。

## Kitsune Router 1.0.6 — 2026-11-05 源码后续更新

本次源码更新加强请求与账户隔离、原始签名历史、OAuth/项目绑定验证和连接凭据检查。
更新涵盖 121 个提供商的目录审查、实测请求转换/SSE CPU 优化、CLI 的 SQL.js 打包与
本地运行时安装修复，以及在 Codex 因账户套餐拒绝模型后的隔离路由提示。
依赖关系同步至已审查的稳定版本快照，包括 Next 16.4.5、Vite 8.3.6 和 Vitest 5.1.0。

源码验证不代表 npm/GHCR 已发布、已部署或实际账户拥有模型使用权限。
原有产物记录保持不变；升级时请保留现有私有数据和密钥。

[源码技术说明](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.6.md) · [源码与产物状态](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.6.md)。

后续稳定版读回选择了 **Undici 8.12.4**。源码／runtime 验证与 GitHub Release、npm、GHCR 的发布／读回是独立门槛；各渠道的实际结果和可获取性以 [1.0.6 发布验证记录](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md)为准。本条补充不自行宣称发布完成或上游账户权限。

## Kitsune Router 1.0.5 — 2026-10-31 源码收尾

1.0.5 汇总下方带日期的源码开发记录，增加显式 OIDC nonce 校验，限制 Kiro
模型目录的资源生命周期，保留模型流的终止错误及 Cloudflare 图像内容。
同时包含 ByKitsune 集成、按提供商核实的客户端版本与模型目录、已记录用量和
价格的准确性修复，以及更平滑的控制台导航。

源码版本、本地验证和已发布产物是不同的证据。本条不代表新的 npm/GHCR 发布、
GitHub Release 或生产部署。原有 1.0.2 产物记录及标签保持不变；受阻的提供商来源
和未知价格仍保留文档中说明的限制。

[源码技术说明](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.5.md) · [源码与产物状态](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.5.md).

稳定版 npm 依赖更新还同步 Next/React，处理 SAML/PKI 兼容性，并修复 CI 依赖审计，保留原有安全检查。

[Dependency / CI evidence](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/27-dependency-upgrade-and-ci-repair-2026-10-31.md).

## 未发布 — 定价、模型能力与本地化审查

- 使用固定版本的官方models.dev源码重建结果审查全部1,302条注册记录。
  移除缺乏依据的通用token上限，修正产品级能力，并将CommandCode和组合模型的
  输出上限与网关执行规则保持一致。
- 增加经过验证的不可变价格观测，每六小时尝试刷新，按请求记录时间选择有效时间
  不足24小时的观测。未知费用、订阅和非token单位不会被视为免费。
- 增加只读价格诊断，说明有效费率来源和未映射状态；保留Ollama缓存计数并适配Cloud余额回退。
- 修复动态文本与属性翻译，保护代码和标识符，并扩展UI文本目录与语言字典。

[完整审查与验证边界](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/22-pricing-capability-localization-2026-10.md)。

## 未发布 — 2026-10-29 源码跟进

以下源码变更与 1.0.2 产物分开，不代表已发布、部署、获得真实账户访问权限或与账单一致。

- 在 OpenAI 和 Codex 目录中添加 GPT-6.1 Terra；OpenAI 路由使用 Responses
  保留工具。API 价格仅为估算，不是 Codex 订阅账单。
- 对齐 CommandCode 1.88 请求头；隔离转换请求的会话，并在重试时保留同一线程标识。
- 保留有效的 Google 模式数组边界，并将观察到的 Copilot 上下文超限与账户配额耗尽区分开。
- 已提交的用量更新会合并触发所选时段的统计和图表刷新；旧快照保留原时段标签，失败时可重试，
  请求实时信息独立流式更新。原浏览器问题的根因尚未确认。
- Ollama Local 语音和嵌入需要有效连接，API 密钥可选。语音默认 WAV，支持 PCM 和
  JSON 包装的 WAV，拒绝 MP3；候选标签和嵌入模型列表不证明模型已安装。
- 移除无提供商范围的通用价格回退会降低未来用量的价格覆盖：部分原有数值的订阅或网关
  路由现在显示未知，已保存的历史费用不变。精确提供商/模型参考价格不是账单；只有少量
  文本模型在采集后 24 小时内可用于估算。

[源码审查与限制](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/21-upstream-9router-2026-10-29.md#2026-10-29-source-follow-up)

## 未发布 — 仪表盘、移动导航与 agent skills

当前源码更新仪表盘布局、本地打包的 DM Sans 字体、Usage 动效、ByKitsune 官方
图像、移动快捷导航和可搜索的语言选择器。全部九个项目 skill 均按网关实际的
模型发现、认证、请求与响应处理进行审查。这些变更不会移动不可变的 1.0.2 标签，
也不代表新的 npm/容器、托管文档或生产部署。参见
[源码变更日志](https://github.com/ByKitsune/kitsune-router/blob/master/CHANGELOG.md#unreleased)
和 [UI 设计指南](https://github.com/ByKitsune/kitsune-router/blob/master/docs/UI-DESIGN.md)。

## Kitsune Router 1.0.2 — 私有容器已发布，匿名访问待确认，npm 受阻

不可变标签 **`65c8b97d783becab3f1e1210d2ab9ce67992e13b`**；PR #2 合并于 `23375bf1`。精确源码 SSH **9,041 通过、100 跳过、断言/套件零失败**；严格 lint、18 项 docs 测试/静态导出、app 构建和 pack 通过。CI `40468830176` 在相同源码树通过。本地 tarball 安装/运行/升级、六种容器重启及精确源码浏览器检查通过，但不是已发布产物。测试只 mock 子进程 `Date`，不改变生产排序；warning 仅影响 npm publish，不改变 pack。

npm `40469972263` 门槛/docs/pack 通过，但 publish 被 **E403** 拒绝，要求 2FA 或启用 bypass 2fa 的 granular token；公开读回 HTTP 404。原始 CI 产物 `12718343077`，SHA-256 `a52d736ade6b8cbcf17ba114c9b55018956a7f1b35c4280edcae2912de8a3114`，与本地 tarball 字节不同；两者独立 help/version/runtime/upgrade smoke 均通过，原状态/密钥保留，秘密 0600，优雅退出 0。用户 GitHub UI token 替换未确认，不追溯认定 1.0.1 错误原因。

早期 GHCR `40469972099` 在构建/推送前失败，首次恢复 `40483141695` 因调用者 `GITHUB_SHA` context 在 registry 前停止。PR #4 合并于 `802c61bf`，采用明确 API 源码验证。成功恢复 **`40485038668`** 用该 tooling 发布不变 runtime `65c8b97d`，门槛 9,041/100 跳过/零失败，labels/SLSA v1/SPDX 验证及 `latest` 提升通过。独立认证读回确认 `1.0.2`/`latest` 索引 **`sha256:7abd76eee998d516020cbe015e6989394085dbfc7c330559e945a2c21494d45b`**。已发布镜像 `af6416b6` 经 16 层/rootfs 校验及六种真实 SSH start/restart 场景通过，健康版本 1.0.2、密钥稳定/0600。包仍 **private**，Public 选择未确认，匿名 grant HTTP 401。npm 受阻；无 GitHub Release/生产部署，预览未更新。早期失败、tooling/runtime 和各产物身份保持分离。[1.0.2 证据](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.2.md) · [技术日志](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.2.md)。

## Kitsune Router 1.0.1 — 不可变尝试，未建立发布成功

`v1.0.1` 固定于 **`745834026a5a9f55dffce40c0ad01bf3106e8237`**；PR #1 合并至 master `ce752a9f`。SSH **9,039 通过、100 跳过、零失败**，CI `40463259397` 通过。GHCR `40465152324` 精确源码门槛 **9,038 通过、一项失败**（`db-scoped-cache:216`），在登录/推送前停止；未发布规范 1.0.1 镜像。

npm `40465152995` 精确门槛/docs build/pack 通过，但 publish 失败；冗长输出截断最终错误，原因尚未知。原始产物 `12716498091` 已保存，tarball SHA-256 `f00e2f581631065a9afa4719999487bf2f5eba31c096393d2a9141fb13bd55e8`；2026-10-27 公开读回 HTTP 404，未创建 GitHub Release 1.0.1。见 [尝试记录](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.1.md)。历史迁移测试 **58 总数包含八项拒绝**，生产对不可读 same-UID 状态仍 fail-closed；限定 UID 65534 Linux 证据不是普遍非 root 支持，原生 Windows/macOS 迁移未验证。ByKitsune PR #6 在 `73a14982` 合并，无生产部署。旧数量不验证 1.0.2。

## Kitsune Router 1.0.0 — 保留尝试标签，未发布 npm/GHCR

不可变 `v1.0.0` 位于 `390a65677c06a30084386d2a2adf8b0c48709281`。非 root 所有权工作流失败，未完成发布。**9,029 条通过**是该候选历史证据，不验证 1.0.1。下方保留当时范围。

**Your models. Your routes.** 由 [ByKitsune](https://bykitsune.com) 维护与赞助，无强制账户/提供商顺序。目标仓库 `ByKitsune/kitsune-router`、包 `@bykitsune/router`、命令 `kitsune-router`、工具标识 `kitsunerouter`、规范镜像 `ghcr.io/bykitsune/kitsune-router`。

先停止旧写入者并整目录备份。默认迁移可验证复制 `~/.zenrouter`/`~/.9router` 到 `~/.kitsune-router`，保留原件且不覆盖已有目标；显式 `DATA_DIR` 优先。保留秘密、auth、加密派生输入和受信任证书。变量 `KITSUNE_ROUTER_*`、扩展头 `x-kitsune-router-*`；标准 `/v1/*` 与端口 20128 不变。

此失败尝试未发布 npm/GHCR。保留旧标签、范围与证据，当前 1.0.2 接续仍待完成。[尝试记录](https://github.com/ByKitsune/kitsune-router/blob/master/releases/RELEASE_NOTES_v1.0.0.md) · [历史技术日志](https://github.com/ByKitsune/kitsune-router/blob/master/docs/CHANGELOG_v1.0.0.md) · [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)。

> **历史边界：** 下列内容保留当时 ZenRouter 名称、产物、URL 和测试证据，不是 Kitsune 0.x 发布，也不验证当前源代码。请用 [当前安装](/zh-CN/getting-started/installation/) 而非历史升级命令。下方 Unreleased 工作记录于品牌迁移提案之前。

## 品牌迁移前的历史 — 十月一致性修复

- 修复 Next.js fetch 包装器与网关传输层之间的递归调用，恢复聊天、OAuth 刷新、用量和目录请求，不改变账户及代理策略。
- 源码构建和测试前检查直接依赖与 lockfile 是否一致。使用 `npm ci` 重新安装，不打包旧的 Next.js/Undici 依赖；已发布的 0.9.13 产物保持不变。

[传输修复与可复现源码构建](https://github.com/ZenRouter/ZenRouter/blob/master/docs/audit/20-fetch-transport-recovery-2026-10.md)

- 更新已核实的上游稳定客户端身份与模型目录，审计精确供应商价格和原生媒体计费单位；按记录的用量时间选择时段及已公布的替代价格，再应用用户覆盖。
- 显示每个已注册模型的有效或未知价格，增加保留编辑内容的供应商/模型搜索；账户套餐、客户端形态、订阅额度与 API 账单保持区分。
- 修正 TokenHarbor 精确免费路由及供应商范围内的实际速度等级估算；区分原生缓存写入生命周期、未知费用与用户显式覆盖。
- 显示已知小计和未定价请求数，不把小计冒充完整总额，也不重新定价历史记录。
- 统一授权、私有持久化、取消/代理策略、推理限流及真实失败指标；选择性移植经复现的十月上游协议与 CLI 修复。
- 对齐源码验证和发布保护。这些源码变化不追溯修改不可变的 0.9.13 产物，也不证明真实供应商可用性或账单一致。

[范围、来源与验证边界](https://github.com/ZenRouter/ZenRouter/blob/master/docs/audit/17-october-reconciliation-2026-10.md)

## 0.9.13: 2026-10-19

- 修复 Antigravity Claude 模型测试中的错误 thinking 预算限制，保存供应商 thinking 默认值，不改变实际客户端的输出上限。
- 为 OpenAI/Codex 增加独立的 Auto、Standard、Fast、Ultrafast 控件，使用原生 `service_tier` 和正确的 Responses 路由。
- 保留上传文件和工具附件；仅在当前请求中跳过已知不符合条件的账户，不惩罚账户健康状态，也不降低所选速度等级。
- 防止过期异步响应覆盖已保存的选择或验证新的测试配置；区分请求等级、实际等级和未知的高级等级费用。
- 实现验证：Node 22/24 各通过 6,248 项普通测试，另有 3 项预期失败及 100 项可选跳过。合成测试不证明真实权限、吞吐量或账单；更快等级可能更贵。

[发布说明](https://github.com/ZenRouter/ZenRouter/blob/v0.9.13/releases/RELEASE_NOTES_v0.9.13.md) · [技术变更](https://github.com/ZenRouter/ZenRouter/blob/v0.9.13/docs/CHANGELOG_v0.9.13.md)

## 0.9.12: 2026-10-19

- 原生及转换请求保留工具截图的媒体类型和 thinking 选择，包括 Ollama、CommandCode。
- 保留 OpenCode JSONC 配置；数据库导入后刷新认证、模型与配额缓存。
- 移除 node-forge 依赖链，加强代理/DNS 边界，取消请求后立即停止重试。
- 加入 Antigravity Argon CLI/配额支持，依据来源修正模型价格与生命周期，不虚增上下文或输出上限。
- 实现验证：Node 22/24 各通过 6,052 项测试，跳过 100 项可选测试，零失败；四个 lockfile 审计零告警。这不证明真实供应商访问权限，也不是安全保证。

[发布说明](https://github.com/ZenRouter/ZenRouter/blob/v0.9.12/releases/RELEASE_NOTES_v0.9.12.md) · [技术变更](https://github.com/ZenRouter/ZenRouter/blob/v0.9.12/docs/CHANGELOG_v0.9.12.md)

## 0.9.11: 2026-10-17

本版修复定制 ZenRouter 网关的多轮视觉、推理参数、原生协议错误和缓存计费估算。

- 图片在工具结果、压缩后的历史、文本压缩及跨供应商转换中保持多模态类型，不再把 base64 序列化成普通文本。
- 保留 thinking 配置、工具 ID、签名及 SSE/JSON 错误。不支持的原生参数明确报错；无效请求不会让健康账户进入冷却。
- 按供应商产品及完整模型 ID 对照 10 月 17 日的 models.dev 数据，独立处理上下文、输入和输出上限，区分未知费用与免费零值。
- 价格编辑器只保存实际修改的覆盖项。Gemini 2.5 Pro 和 Flash-Lite 仍对已符合条件的项目保留展示；此前的全球退役结论不正确。

**安全警告：**应用和 CLI 仍包含未解决的 [node-forge GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv)，GitHub 尚未列出修复版本。协议测试不证明真实账户权限或实际账单。

[发布说明](https://github.com/ZenRouter/ZenRouter/blob/v0.9.11/releases/RELEASE_NOTES_v0.9.11.md) · [技术变更](https://github.com/ZenRouter/ZenRouter/blob/v0.9.11/docs/CHANGELOG_v0.9.11.md)

## 0.9.10 — 2026-10-16

本补丁版包含 0.9.9 发布后、对审计发现进行代码复核时所做的更改。npm 版本不可变，因此这些更改此前不在任何已发布版本中。无破坏性 API 变更；首次启动时会自动添加两个数据库列。

### 修复

**已停用模型不再被宣传。** `gemini-2.5-pro` 与 `gemini-2.5-flash-lite` 均返回 404 *"is no longer available to new users"* —— 分别复现 5/5 与 2/2，并有 30 天生产日志佐证。两者此前都被列出且看似可用。现在它们被隐藏，但 id 保留在注册表中，因此已保存的组合会解析为明确的失败而非 404。

**十五个 `deprecated` 模型仍在被提供。** 该标记存在且有文档，但仅被面板 UI 使用 —— API 路径上根本没有任何过滤。在一个 deepseek 连接处于活动状态时复现：两个已停用的兼容别名被列出。现已过滤，并有一个重要区分：**提供商级**的 `deprecated: true` 是针对 claude/codex/antigravity/… 的 ToS 风险提示，不得隐藏该提供商的模型。

**Gemini 上下文窗口是被扣留，而非未知。** 十一个记录声明窗口未验证，从而将其置空；由于 `/v1/models` 仅在值为有限数时才输出 `context_length`，**334 个模型中有 17 个**在到达客户端时完全没有窗口。models.dev 的官方条目为这些 id 公布了 1,048,576，且路由确实在提供服务，因此删除该数值是最差的选择。现在缺少窗口的模型降至 **12** 个，且每一个都是确实无法提供或确实未经验证。

**两个静默数据丢失的翻译缺陷。** `openai-to-cursor` 用硬编码的 32000 覆盖客户端的 `max_tokens` —— 请求 200 的客户端收到了 32000；该常量现在是下限而非覆盖。`openai-to-commandcode` 将格式错误的工具参数变成 `{}` 且没有任何提示，模型因此收到一个没有参数的工具调用，且没有任何迹象表明数据丢失。

### 新增

**TTFT 终于可测量。** 流式处理器早已计算首令牌时间并打印出来，但从未存储 —— 这正是审计必须解析 304 行日志才能报告 5,471 ms 中位数的原因。现在它被持久化到可空列（写入 NULL 而非 0，避免未测量的请求拉低中位数），并作为 `zenrouter_ttft_ms{quantile=...}` 在 `/api/metrics` 上公开。

### 说明

本版本有三项发现来自复核既有结论而非轻信：审计报告有 **3** 个模型 `context_length` 为空，实际为 **17** 个；`gemini-3.5-flash-lite` 与真正停用的模型一同出现，但返回 **HTTP 200**（此前的 429 是配额）；而 250,000 其实是 `claude-sonnet-4-6` 的 *Antigravity 桥接*上限，Anthropic API 窗口为 1,000,000。

## 0.9.9 — 2026-10-15

> **从 0.9.7 升级？本版本同时包含 0.9.8。** 0.9.8 批次于 2026-10-13 准备但当时未发布，后于 **2026-10-16 补发**为独立版本，各注册表的 `latest` 仍保持 0.9.9。0.9.9 是 `v0.9.7` 到 `v0.9.9` 之间的 45 个提交，因此包含 0.9.8 的全部内容——严重依赖告警清除与 Tier-1 上游移植——以及以下全部内容。**建议使用 0.9.9：** 0.9.8 不包含以下任何审计修复。

本版本回应一次外部审计（11 份文档）以及对 [models.dev](https://models.dev) 的全量目录校验。每一处问题在修改前都已在运行中的网关上复现，每个修复都附带回归测试。需要 **Node.js >=22.19.0**。包名仍为 `@joyccn/zenrouter`，命令仍为 `zenrouter`。无破坏性 API 变更。

### 安全

**单个客户端不再能耗尽所有上游。** `apiKeys` 表完全没有配额列，`validateApiKey()` 只返回布尔值，因此没有任何东西限制*客户端*的消耗——唯一的限制是面板登录限流和*上游*账户冷却。`/v1` 现在按密钥限流（600 RPM、120/秒突发，可用 `V1_RATE_LIMIT_RPM`/`V1_RATE_LIMIT_BURST` 调整），桶标识经过哈希、计数器表有上限，429 返回 `Retry-After` 与 `x-ratelimit-*`。默认值来自实测流量（峰值约 246 请求/分钟 → 约 30 倍余量）。

**内部路由细节不再泄漏。** 生产环境返回 `"No active credentials for provider: openai"`，暴露了上游提供商。图像、视频、搜索、tts、stt、embeddings、fetch 与 Gemini 原生处理程序中都存在同样措辞。客户端现在收到中性消息；Zen 自身生成的机器可读诊断（`output_budget_exhausted` 等）仍会转发。

**账户邮箱已从日志中移除。** journald 中有 589 行包含 27 个唯一邮箱，因为 `connectionName` 解析为 `displayName || name || email || id`。身份现在是加盐的短哈希——仍可检索和区分，但不可逆。

**被吊销的令牌按永久处理，而非临时。** `token_revoked` 不匹配任何规则，落入通用 401 冷却，于是一个已失效的账户每 2 分钟被重试一次：生产环境 8 小时内 31 次事件，其中一个账户被重试 16 次。现在改为 1 小时冷却并带有 `needs_reauth` 状态。刷新尝试被有意保留：与组织策略拒绝不同，被吊销的令牌仍可能通过有效的刷新令牌恢复。

**基础安全响应头与显式 CORS 白名单。** 网关通过 Cloudflare 隧道对外发布（`zen.hlcyn.xyz` → `127.0.0.1:20128`），因此这不是表面文章。

### 修复

**自动更新恢复可用。** 代码使用未注册（返回 404）的裸名称 `zenrouter` 查询 npm，因此 `/api/version` 始终报告 `latestVersion: null`，更新器的安装命令也会失败。现在带作用域的 `@joyccn/zenrouter` 是版本路由、更新器与落地页共用的唯一常量。

### 路由与错误

**上下文溢出不再被报告为 502。** 过长的提示在 200 OK 的 SSE 流内以 `context_length_exceeded` 形式到达，并被转换成 503 → 502。ByKitsune 会重试 502，于是一个永远不可能成功的提示被反复重试，同时每个健康账户依次被锁定 30 秒。现在返回 400 与 `invalid_request_error`，且不轮换账户。

**上下文窗口被低报最多 778k token。** `/v1/models` 把 Codex CLI 的上限（872,000；GPT-5.6 为 272,000）作为 `context_length` 发布。实测：宣称 272,000 的模型实际接受 402,486 token，宣称 872,000 的接受 902,486 token，真实上限为 922,000。GPT-6/GPT-5.6 现在报告 API 规范（1,050,000 / 922,000 / 128,000）；CLI 上限保留在 `limits.cliDefaultContext`/`cliMaxContext`。

**流中途失败现在会标记账户。** 此前在 200 响应头之后失败的账户仍留在轮换中，导致每个请求都返回 200 与截断内容且从不故障转移——这是基于状态码的监控看不到的故障。客户端断开无法进入该分支。

**上游的 `Retry-After` 曾是死代码。** `checkFallbackError` 接受一个 `Response` 来读取该响应头，但没有任何调用方传入，因此返回 `Retry-After: 3600` 的上游在几秒后就被重试。

**意外异常会被记录。** 一个裸 `catch {}` 返回通用 500，同时给客户端一个在日志中根本不存在的 `serverRequestId`。现在会连同该 id 记录错误名称、消息与堆栈。提示与响应内容永不记录。

### 翻译

`top_p`、`stop`/`stop_sequences`、`seed` 与 `metadata.user_id` 在多段转换中丢失，因此设置 `stop: ["</end>"]` 的客户端在网关路由到 Claude 时会收到未截断的输出。工具失败结果通过 OpenAI 工具消息并不存在的非标准 `is_error` 字段传达，接收模型可能据此认为工具执行成功；现在改为内容内的 `[tool_error]` 标记。

### 目录

依据 models.dev 官方厂商条目修正了五个窗口：`gpt-4.1*`（1,000,000 → 1,047,576）、`command-a-translate-08-2025`（128,000 → 8,000，超报 16 倍）、`ministral-3b/8b/14b`（128,000 → 131,072/262,144）、`codestral-latest`（128,000 → 256,000）。朴素比较报告了 206 处差异，排除单位惯例（256000 与 262144）和网关自有上限后，真实差异为 5 处。ChatGPT 账户拒绝的四个 Codex 路由（`gpt-5.5`、`gpt-5.4`、`gpt-5.4-mini`、`gpt-5.3-codex-spark`）现在带有 `routeAvailable: false` 与机器可读原因。

### 新端点

`GET /api/health` 现在是真正的探针：真实读取数据库，存储不可用时返回 **503**，并报告运行时长、版本、被锁定账户数与需重新认证数。`GET /api/metrics` 提供 Prometheus 文本（使用的模型、按状态码的失败数、在途请求），需令牌访问且严格聚合。

### 校验与限制

隔离测试套件：**1,436 个文件、4,525 个用例 — 4,424 通过、0 失败**；`npx eslint .` 干净。注册表基线逐字节一致。已在隔离 `DATA_DIR` 上运行时验证：健康 JSON、安全响应头、CORS 白名单、带 `Retry-After` 的 429，以及未认证时 metrics 返回 401。目录工作属于元数据：不构成账户权益或实时可用性保证，且有 448 行在 models.dev 中没有参照。本版本并非无漏洞：`node-forge` 公告仍无上游修复，其受影响路径仍不可达，这一点由测试断言。

## 0.9.8 — 2026-10-13

清除默认分支上的严重依赖告警，并合入 9router 上游同步分析的 Tier-1 批次。二十项变更，每项独立提交并测试。需要 **Node.js >=22.19.0**。包名仍为 `@joyccn/zenrouter`，命令仍为 `zenrouter`。无破坏性 API 变更。

### 安全

**已清除严重项：** `proxy-addr`（GHSA-jqcg-44mw-7w3h，通过 IPv4 映射 IPv6 信任子网进行 IP 欺骗）仅来自 `express`，而后者虽在 `dependencies` 中声明却从未被导入。该依赖被移除而非固定版本；锁文件减少 40 个传递依赖。`marked` 与 `selfsigned`（仅测试使用，现为 devDependency）一并移除。

**本版本并非无漏洞，也不作此声明。** `node-forge` GHSA-86w9-cpqp-85rv（高危）上游尚无补丁（1.4.0 为最新）。其唯一生产消费者只解析、生成、签发和序列化证书，从不调用签名验证函数，因此受影响的 RSA PKCS#1 v1.5 验证路径在此代码库中不可达 —— 现由测试断言。

### 用量与计费

OpenAI 兼容的流式请求现在发送 `include_usage`，缓存命中按缓存价格计费而非按字符估算。Codex 图像请求将真实 token 计入用量历史。带 effort 后缀的模型按基础模型价格计费，而非 `$0`。

### 路由与回退

表示"额度耗尽"的 400 现在会继续尝试组合中的下一个模型。聊天端点支持 `x-connection-id` 账户固定并自动回退。模型选择器不再展示连接全部禁用的提供商。

### 翻译与协议

`strict` 工具声明在双向翻译中保留。Chat 的 `response_format` 映射为 Responses 的 `text.format`，Responses 专有的 `text` 字段在返回时移除。CommandCode 输出被限制在其真实的 200k schema 上限。

### 目录

Antigravity Claude Sonnet 5.5 / Opus 5.5、CodeBuddy CN `kimi-k2.8-preview` 与 `deepseek-v4.1-flash`、LongCat 2.5、对齐 3.8 世代的 MITM 映射，以及新增的 ParalonCloud 提供商。目录条目仅为声明，不代表账户权益或实际可用性。

### 验证

隔离测试套件：**1,386 个文件、4,335 个用例 —— 4,234 通过、100 跳过、1 todo、0 失败**（Node 24.19.0）；lint 零警告。注册表基线逐字节一致。生产构建与隔离 `DATA_DIR` 的 standalone 冒烟测试通过；未使用生产账户或计费推理。

[GitHub release](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.8) · [Complete changelog](https://github.com/ZenRouter/ZenRouter/blob/master/CHANGELOG.md) · [Technical details](https://github.com/ZenRouter/ZenRouter/blob/master/docs/CHANGELOG_v0.9.8.md) · [Release notes](https://github.com/ZenRouter/ZenRouter/blob/master/releases/RELEASE_NOTES_v0.9.8.md) · [Previous release 0.9.7 (historical)](https://github.com/ZenRouter/ZenRouter/blob/master/releases/RELEASE_NOTES_v0.9.7.md)

---

## 0.9.7 — 2026-10-06

本版本汇总此前已合并的全部维护变更；版本号升级本身不增加独立产品功能。需要 **Node.js >=22.19.0**。包名仍为 `@joyccn/zenrouter`，命令仍为 `zenrouter`。

### 目录与客户端身份

新增 **120 个提供商/模型条目**（100 个聊天、8 个图像、6 个嵌入、6 个 TTS）及 **342 条有来源的元数据记录**；**827 个历史条目仍未逐项验证**。区分 API、IDE/OAuth 和编程套餐的限制、价格及未知值。修复提供商/定价别名、模型传输选择、免认证发现、跨服务类型重复 ID、实时/自定义能力、输入/上下文/输出限制及长上下文/自定义定价。非 token 计费不伪装成 token 单价，未知价格不代表免费。更新已研究的客户端身份和 Gemini/Copilot 端点专用请求头，不赋予额外 beta 权限。

### 推理与用量

显式及可空输出上限和提供商原生思考模式保留到最终序列化，不暗中提高付费上限。保留 Responses 推理字段，并依据 Claude 实际出站交错支持处理预算，包括 beta 被拒后的重试。记录预算耗尽尝试的真实用量，Gemini 思考 token 只合并一次；保留未完成终态、部分输出和拒绝，避免终态后取消的重复持久化及组合流被误判为空而重放。不新增自动扩大预算的重试。Codex OAuth、OpenCode Muse 和 Cursor 仍不执行公开 API 的上限；token 上限不是总金额预算。

### 有依据的网络搜索

裸提供商名称与 `provider/search` 选择服务默认值，而非上游模型名。派发前验证显式选择及组合成员所属关系。Antigravity 使用独立 sandbox、真实项目/request/session ID、模型/思考映射、Google Search 和每账户严格代理策略。从答案和引用上下文中排除 `thought: true`。特定 Gemini 模型 404 只尝试一个账户；准确匹配但含义不明的 Antigravity 资源 404 最多尝试 **三个**，不为健康账户写入冷却。成功只清除对应搜索范围，其他认证/配额回退不变。

### 依赖、安装器与界面

升级 React **19.3.0**、ESLint **10.12.0**、Vitest **5.0.3**/Vite **8.3.2**、Undici **8.11.2**。保留 Node 22 dispatcher、CONNECT、DNS 固定、取消和严格代理失败时禁止直连的策略，移除未使用依赖。安装器验证准确的最低运行时和新链接的 CLI。打包 Monaco **0.57.0** 及同源 worker，修复文档 markdown/语言切换和 React 警告，同时保留草稿与 hydration 安全。有限 ESM 边界不改变 CommonJS 启动器；保留可选 SQLite 回退。

### 发布保护

手动 npm/Docker 流程要求真实稳定标签及精确源提交；npm provenance 也必须匹配 dispatch ref/SHA。发布前保存原始 tarball，重试时根据 registry SHA512 校验恢复。全局串行化和数字版本比较阻止旧版本重试覆盖更新的 `latest`；缺少原始恢复 artifact 时安全停止。

### 验证、安全与升级限制

既有验证覆盖隔离测试、零警告 lint、应用/CLI 构建、文档导出、浏览器检查及真实 loopback/standalone SQLite 搜索与用量验收。最终本地发布验证：Node 22.23.2 上 **494 个测试文件，4,091 项通过，100 项跳过，1 项 todo，零失败**；零错误/警告 lint、CLI 打包与 Docker 冒烟测试均通过。未使用生产账户、真实上游推理、新增付费重试或自动部署。目录研究 **不证明账户权限或上游实际可用性**。

TLS 验证保持开启；自签名例外仅限具体测试请求，不是全局设置。**node-forge 和 braces 的安全公告仍未解决**，不宣称本版本没有漏洞。发布后可安装 `@joyccn/zenrouter@0.9.7` 或使用固定镜像 `joyccn/zenrouter:0.9.7`。容器发布流程仅面向 **linux/amd64**；持久化 **/app/data** 并在升级前备份。文档不证明发布已完成或标签已可用。

---

[GitHub 发布](https://github.com/ZenRouter/ZenRouter/releases/tag/v0.9.7) · [完整变更日志](https://github.com/ZenRouter/ZenRouter/blob/master/CHANGELOG.md) · [技术详情](https://github.com/ZenRouter/ZenRouter/blob/master/docs/CHANGELOG_v0.9.7.md) · [发布说明](https://github.com/ZenRouter/ZenRouter/blob/master/releases/RELEASE_NOTES_v0.9.7.md) · [上一版本 0.9.6（历史记录）](https://github.com/ZenRouter/ZenRouter/blob/master/releases/RELEASE_NOTES_v0.9.6.md)
