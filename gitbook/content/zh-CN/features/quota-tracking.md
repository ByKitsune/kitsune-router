# 配额与用量

Kitsune Router 在本地记录用量，并显示受支持上游提供的配额/重置数据。用量估算、提供商额度和账单不是同一概念。

## 正确理解数据

- 若上游只报告了 72 个 token 的总量，不能推断输入为 72、输出为 0。当前 `master` 在明细中以 **Partial usage** 标明缺失的分类；本地估算也与上游实测分开。
- 配额可能按账户、模型、服务或窗口划分。探测失败不等于重新获得额度或账户无效。
- **未知价格不等于免费。** 已知小计加未定价请求数不是完整总额。
- 实际速度档位可能不同于请求档位；订阅积分不是 API 美元账单。见 [速度](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md)。
- 重试可能计费；客户端取消不证明上游已停止计费。token 上限不是完整金额预算。

## 按网关密钥核对

在 1.1.2 的 **Endpoint → API Keys → Show usage** 查看今天、近 30 天和全部保留历史。按密钥筛选时使用 **Key ID**，不要粘贴密钥原文。`today` 按服务器本地日历日统计，`24h` 是滚动窗口，两者不必相等。

在发布后的 `master` 上，打开 **Usage → Select API key** 比较各密钥，选择一行即可筛选图表、分类统计和活动记录。要核对上个月，在 **Custom** 中填写 **Start Date** 和 **End Date**，再点 **Apply**。按网关本地日期计算，首尾都算，共 1 至 60 天，结束日期不能晚于今天；选到今天时只统计到当前时刻。

通过管理 API 查询时，使用已登录的仪表盘会话或本地 CLI 的 `x-kitsune-router-cli-token`，不要用推理密钥。参数 `keyId` 填稳定标识；自选日期同时传 `startDate`、`endDate`（`YYYY-MM-DD`），不能再传 `period` 或 `view`。`/api/usage/keys` 返回 `keys` 列表，`/api/usage/stats` 返回总量和分类统计。按密钥只统计仍能归属的请求，未筛选的日历总量还可能包含仅剩每日汇总的旧记录。[按密钥查询示例与返回字段](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#per-key-usage-reports)

[SQLite schema 8](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md#schema-8-client-keys-in-usage-records) 按稳定标识归集用量。同一 ID 下轮换密钥可保留统计；掩码相同的两个密钥不一定属于同一组。配置和旧备份仍可能有完整凭据。

## 配额操作的影响

- **Quota Tracker → Hide connection** 只在当前浏览器隐藏该行，不停止路由或已启用的自动探测。用 **Hidden connections** 恢复显示。要为未来请求保留额度，请改用[账户用量阈值或定时暂停](/zh-CN/features/smart-routing/)。
- 当前源码的 **Auto-ping** 仅适用于主动启用且符合条件的 Claude 和 Codex OAuth 账户。它会重新检查账户状态，Codex 还要核对该账户的模型目录。探测可能产生付费请求；成功不代表新窗口已经开启，也不会兑换重置额度。
- 使用 Codex 重置额度的操作不可逆。确认时会选择最早到期的可用额度，失败后不会自动改用另一份。若结果不明，先查账户用量和剩余额度，不要连续确认。

## 仪表盘刷新

在 2026-10-29 的源码变更中，用量更新提交后会合并触发所选时段统计和图表的刷新；连接或重新连接时也会刷新。连接旧服务器时，累计总量或明细的变化可触发刷新，但全时段快照不会替换所选时段的数据。升级前已打开的标签页需要重新加载，才能使用新版客户端。

刷新失败时，仪表盘保留上次成功的数据，并标明数据实际对应的时段；可使用重试按钮，若会话过期则重新登录。仅仅经过一段时间不会触发刷新：请切换时段或重新加载页面。如果被比较的所有累计总量和明细均未变化，旧版数据流也无法发现变化。生产环境中原先仪表盘问题的根因尚未确认。

## 价格覆盖范围

models.dev 参考值按提供商产品和模型 ID 匹配。目录估算只采用兼容的公开按量付费文本 token 费率，不把订阅、媒体单位或询价产品当成文本价格。调度器每六小时尝试获取并验证完整目录。观测从实际取得时刻起有 24 小时的适用窗口，按请求记录时间选用。获取失败或 HTTP 304 不会延长有效期；`MODEL_CATALOG_SYNC=off` 关闭网络刷新，但仍能读取已有观测。[12 月 12 日目录审查](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-12-modelsdev-refresh.md)

**查看现价对比不会改写历史。** 如需用现价更新估算：

1. 在 **Usage** 选择时段，展开 **Update usage estimates**。只补缺失费用时选 **Fill missing prices only**；选择同时刷新已有估算可能使历史合计升高或降低。
2. 如需按公开 API 费率估算 Codex 或 Claude Code 用量，单独勾选本次更新选项。为未来请求记录 API 等值费用是另一个开关，默认关闭。购买的 Codex 积分不计入美元小计。
3. 选择 **Preview changes**，核对受影响的请求数、金额及跳过原因，再决定是否 **Apply changes**。手动定价和提供商报告的实际收费受保护。操作中断后可能已有部分批次提交，请重新预览。[更新规则](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-price-history.md)

用量账本目前不保存 OpenCode 返回的 `usage.cost` 和 `usage.opencode` 中的 Go 额度字段。请在提供商的仪表盘查看这些数值；额度不等于现金收费。对 Codex 的 GPT Image 2，购买积分的估算也与美元费用分开；如果只有合计 token 数，无法按文本和图片分别计算积分。

## 存储与监控

配置和活跃用量共享 `${DATA_DIR}/db/data.sqlite`。`usage.json`/`db.json` 仅是历史迁移输入。使用绝对路径，停止后备份整个目录，包括密钥、身份与证书。见 [运维](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md)。

先检查当前需认证的 `/api/metrics` 输出再写告警，勿对滚动窗口快照盲用 `rate()`/`increase()`。`/api/health` 不验证实时上游权限，历史测试数量也不证明当前版本。压缩没有固定节省比例，真实费用以上游账单为准。
