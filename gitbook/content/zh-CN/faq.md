# 常见问题

## 是什么？

Kitsune Router 是由 [ByKitsune](https://bykitsune.com) 维护/赞助的中立、本地优先 AI 网关，延续 ZenRouter/9Router。**Your models. Your routes.** 请求走你配置的上游，不自动发送到赞助方。

## 为什么安装了 1.1.2 却看不到新选项？

[1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) 已发布，使用 Bun >=1.4.4 安装和运行 [@bykitsune/router@1.1.2](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2)。发布后的 JavaScript `master` 仍显示这个版本号。例如，**Pause routing until** 属于后续源码改动。请核对实际启动的程序和提交 SHA，不能只看版本号。更新工作副本不会自动替换全局安装或容器。[更新日志](/zh-CN/changelog/) · [镜像核验](/zh-CN/deployment/cloud/)

## 需要账户或指定顺序吗？

无需 ByKitsune 账户。按你选择的上游账户和组合顺序使用；各提供商权限、订阅、地域、条款仍适用。通过第三方网关使用 Gemini CLI 或 Antigravity OAuth 可能导致 Google 账户暂停或永久封禁，默认关闭。[了解授权风险](/zh-CN/providers/subscription/)

## 为什么能看到模型却不能调用？

模型目录、已保存的组合和当前账户权限不同。一个组合可以仍在列表中，但其成员都不可用。先核对完整路由 ID、服务类型和当前账户，再检查禁用状态、冷却时间、用量阈值及是否需要重新登录。当前 `master` 对已保存兼容连接执行 **Test All** 时只检查目录；**Test Model** 会发出真实请求，可能计费。[排查步骤](/zh-CN/troubleshooting/)

如果只有 Chat 能用、Responses 报错，请核对[兼容模型的上游 API 设置](/zh-CN/providers/cheap/)。客户端填写的 `/v1` 基址不决定上游支持哪种协议。

## 免费或无限吗？

软件采用 MIT 许可证。上游可能按请求或订阅计费，本地推理也需要硬件。压缩不保证固定节省比例，免费额度不保证持续可用。若上游只报告总 token 数，无法据此拆分输入和输出费用；[用量页](/zh-CN/features/quota-tracking/)的已知小计不等于完整账单。

## 为什么各密钥的用量相加不等于总量？

当前 `master` 的 **Usage → Select API key** 只统计仍有明细且能归属到该密钥的请求。未筛选的日历统计还可能包含旧的每日汇总。请先对齐网关所在时区和日期范围，再按 **Key ID** 对照，不要用名称或掩码合并记录。[按密钥核对](/zh-CN/features/quota-tracking/)

## 配置如何变化？

包 `@bykitsune/router`、命令 `kitsune-router`、工具标识 `kitsunerouter`；项目变量 `KITSUNE_ROUTER_*`、扩展头 `x-kitsune-router-*`。标准 `/v1/*`、`/v1beta/*` 和端口 20128 不变，不要求旧别名。见 [集成](/zh-CN/integration/other-tools/)。

## 数据和云服务？

云同步已移除，也没有默认托管服务。SQLite schema 8 会在用量记录中隐藏客户端密钥原文，但配置、导出和旧备份仍可能包含完整凭据。先停写，再备份整个 `DATA_DIR` 及外部密钥。目录迁移会验证快照和文件、保留原件，不覆盖已有目标。保留原来的加密盐、机器身份和信任根。[迁移说明](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)

## 提示词会发给谁？

推理内容会发给所选上游；若配置了回退，其他获准的成员也可能接收请求。外部压缩服务可能收到提示词和工具结果，不希望发送给它时请关闭相应功能。当前源码可以[按组合排除指定压缩功能](/zh-CN/features/combos/)。请求明细是可选的诊断元数据，不是提示词备份。日志和手动下载的诊断文件仍应保密。[运维与隐私](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#diagnose-safely)
