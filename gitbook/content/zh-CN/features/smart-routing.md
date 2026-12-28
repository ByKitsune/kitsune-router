# 智能路由

Kitsune Router 使用**你配置的**模型与账户，不强制“订阅→低价→免费”的顺序，不优先 ByKitsune，也不要求其账户。

## 选择与回退

直接模型请求选择该路由；组合名称展开你配置的成员及策略，然后在相应提供商内选择账户。直接模型不会自动获得无关的全局回退链。

```text
请求 my-route
  → 已配置成员 A → 符合条件的账户
  → 允许的重试/回退
  → 已配置成员 B，或明确的最终错误
```

请先创建 [my-route 组合](/zh-CN/features/combos/)。组合决定尝试哪些模型，账户策略决定同一提供商内用哪个账户。两者不是同一个开关。

## 让并发请求分散到不同账户

在 **Settings → Routing Strategy → Account selection** 选择全局策略，也可在提供商页面单独覆盖。**Automatic** 优先选活跃请求较少的账户，负载相同时考虑优先级和配额顺序。若希望串行请求也轮换，可用 **Least busy**：负载相同时优先选择最久未被选中的账户。**Session Sticky** 更适合保留会话关联。

流式响应结束前算作一个活跃请求。计数只在当前网关进程内有效，并非跨主机的总并发限制。独立请求可以并行，普通顺序回退不会同时向多个候选账户发送同一份请求。[策略与边界](https://github.com/ByKitsune/kitsune-router/blob/master/docs/LOAD-BALANCING.md)

## 保留账户额度或暂时停用

- **1.1.2 的用量阈值**：在 Codex 或 Claude Code 的 **Edit Connection → Account usage limits** 分别设置 5 小时和每周用量百分比，留空表示该窗口不限。填 `50` 表示已用达到一半就跳过。无法核实已设限窗口时也会跳过。并发和上游上报延迟可能使实际用量越过阈值。
- **发布后 `master` 的定时暂停**：在 **Providers → Edit Connection → Pause routing until** 按浏览器本地时区选未来时间并保存。提前恢复时清空该字段并保存。暂停只影响新的选择，不撤回已发送的请求；到期也不会解除禁用、模型冷却、用量上限或上游限制。

在当前源码的提供商页面，可以按状态筛选或排序，再用 `Shift` 加点击或空格键选择当前页的连续账户。切换页面或视图会清空选择。排序只改变显示；要移动账户优先级，先切回优先级顺序。处于访问限制中的账户不能靠批量启用恢复。

## 限制重试

在 **Settings → Routing Strategy → Chat attempt limits** 限制每个模型选择账户的次数和发起新尝试的时间。提供商和组合限制同时生效；时间用尽不等于强制中断正在输出的回答。

`master` 另有两个默认关闭的进程选项：

- `KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS` 只限制网关自行计算的退避时间，不会缩短上游明确给出的重置时间或解除访问限制。
- `KITSUNE_ROUTER_POOL_WAIT_MS` 允许直接 Chat 请求在首次发送前为已知的恢复时间等一次，最多 30 秒，每个进程最多 64 个请求等待。到时仍要重新检查资格，取消和尝试期限仍然有效。组合回退和仪表盘测试不会在这里等待。

客户端取消、明确的授权或政策拒绝不是换身份重试的理由。已出现输出、工具调用、用量或上游受理结果不明时，先[追踪原请求](/zh-CN/troubleshooting/)，不要自动重发。尝试限制不是金额上限。[用量](/zh-CN/features/quota-tracking/) · [架构](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md)
