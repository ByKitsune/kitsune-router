# 故障排查

先记下网关版本、源码提交 SHA 或镜像摘要、出错时间、端点、完整路由 ID 和响应头 `x-request-id`。**请求中断不代表上游未受理。** 已有部分输出、工具调用、用量或任务编号时，先核对执行结果和账单，不要直接重发。

## 启动与迁移

- **命令不存在或找不到服务文件**：`bun --version` 应为 1.4.4 或更新版本。全局安装可用 `bun pm -g ls` 核对 [@bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2)，再运行 `kitsune-router --check-install`。它不检查账户权限。容器另行[核验镜像摘要与平台](/zh-CN/deployment/cloud/)。
- **端口被占用**：仪表盘和 API 共用 20128。查明现有监听进程和数据路径后再正常停服，不要批量终止进程。
- **源码登录失败**：确认加载了仓库外的私有配置，`JWT_SECRET` 至少 32 个字符。升级时恢复原有有效值，不能重新运行[全新安装](/zh-CN/getting-started/installation/)的密钥生成步骤。
- **账户或用量突然为空**：先停止写入，核对运行用户、绝对 `DATA_DIR` 和容器挂载。独立服务会切换工作目录。显式 `DATA_DIR` 阻止搬迁，但不阻止 schema 8 升级。
- **升级或迁移被拒绝**：停止旧服务、托盘及辅助进程，保留完整私有备份。检查磁盘空间、快照完整性、写入进程和目标目录。不要复制正在使用的 SQLite 文件、删除锁或改版本号。受限 Linux 若无法核实同用户进程的所有权，可在停服备份后用绝对 `DATA_DIR` 原地启动，或请管理员复核。历史 UID 65534 测试未证明所有非 root 环境都能自动搬迁。[迁移与回滚](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)

## 客户端

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

第一条仅检查网关和存储。若返回 503，先查看本地存储错误。第二条使用已签发的网关密钥，不是上游令牌。若它正常而客户端失败，核对最终请求路径：[Claude Code](/zh-CN/integration/claude-code/) 自行追加 `/v1/messages`，[Codex](/zh-CN/integration/codex/) 通过 TOML 中的 `kitsunerouter` 访问 `/v1/responses`。

| 现象 | 下一步 |
| --- | --- |
| 400、`unsupported_parameter` | 按错误中的字段或内容块位置核对请求。先明确所选模型是否支持工具、文档、图片或输出限制，不要静默丢弃内容。 |
| 401、403 或流中出现拒绝 | 区分网关密钥失效、上游需重新登录和服务政策限制。确认暂停、封禁或组织限制时停止发送，通过官方渠道处理，不换账户或代理重试。 |
| 404、410 | 核对完整模型 ID、服务类型、启用状态和退役日期。目录可见不代表账户有权使用。`model_retired` 需要重新选型并确认价格，不能靠重新登录恢复。 |
| 压缩 JSON 返回 400、413 或 415 | 当前源码的共享 JSON 读取器只接受单层 `identity`、`gzip`、`x-gzip` 或运行环境支持的 `zstd`。检查压缩数据是否损坏（400）、大小或 zstd 窗口是否超限（413，窗口最大 8 MiB）、编码是否不支持或叠加（415）。 |
| 429、503 | 区分限额、上游繁忙、网关容量和本地存储故障。只有确认允许重试时才按 `Retry-After` 或重置时间等待。若仅在同时上传时收到 `503` 和 `Retry-After: 1`，检查[并发上传限制](/zh-CN/deployment/cloud/)。 |
| HTTP 200 后流中断、任务状态未知 | 查找完整终止事件、真实工具结果或上游任务 ID。已提交的图片、视频任务可能仍在计费。 |
| `usage_acceptance_failed` 或 `x-should-retry: false` | 不自动重发。前者表示本地用量记录失败，不能据此认定推理未执行；先检查存储、用量队列和上游记录。 |

**为什么 429 没有 `Retry-After`？** 在 1.1.2 发布后的 `master` 上，如果确认整个可用账户池都因用量上限受阻，最早也要等 **超过 5 分钟** 才能恢复，Chat、Responses 和 Messages 可返回 `429`、`x-should-retry: false`，不带 `Retry-After`。请停止自动重试，核对配额窗口。短期限流或同时存在容量故障时，结果可能不同。不能只凭缺少这个响应头就断定额度用尽。

## 在当前源码上追踪一次请求

1. 1.1.2 发布后的 `master` 可从 **Console log** 的请求链接跳转到 **Usage → Details**。用完整、区分大小写的 `x-request-id` 检索。要找提前拒绝的请求，请取消“仅非零 token”筛选。
2. 对照每次尝试的序号、组合路径、提供商、模型及状态。请求明细必须在事发前启用，只记录诊断元数据，不会还原历史提示词。没有明细不等于没有用量。
3. 如需区分准备时间和等待上游响应头的时间，可设置 `KITSUNE_ROUTER_REQUEST_TIMING=1` 并重启。这两项都不等于首个文本 token 的延迟。流建立后超时，另查代理缓冲及[首块和停滞超时](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#transport-budgets)。
4. 排查断流时可临时启用 `KITSUNE_ROUTER_STREAM_DIAGNOSTICS=1` 并重启。每条 SSE 或 NDJSON 流结束时记录一条元数据摘要，不含事件正文。网关已将最后一条事件放入队列，不等于客户端已收到它。
5. 如果 Chat 或 Google SSE 刚返回 200 就报错，可用 `KITSUNE_ROUTER_STREAM_PREFLIGHT_MS` 在发送响应头前短暂检查流开头是否为空或有结构化错误。默认关闭，最多等 1000 毫秒，可能增加首包延迟；这不会让已计费或受理情况不明的请求重新发送。

`KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS=1` 可让新请求日志文件省略敏感和控制类请求头名称，不会清除旧文件。`KITSUNE_ROUTER_ROUTE_HEADERS=1` 可能向所有客户端暴露路由名称，默认关闭。提交 [issue](https://github.com/ByKitsune/kitsune-router/issues) 时只提供最小脱敏复现，不上传 `.env`、日志目录、令牌、签名 URL、原始提示词或证书。[诊断说明](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#trace-a-failed-request)
