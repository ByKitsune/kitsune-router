# API-key 提供商与成本选择

历史“低价”分类只是文档分组，不是优先级或价格保证。按工作负载、能力和当前合约选择受支持提供商或兼容端点。

## 官方 ByKitsune 提供商

当前源码在列表中突出显示 ByKitsune，但不会自动连接或修改回退顺序。若选用它，在 **Providers → Connect ByKitsune** 中添加从 [ByKitsune 密钥页面](https://bykitsune.com/dashboard?tab=keys)取得的密钥，再点 **Fetch Models**。网关使用 Bearer 认证访问 `https://api.bykitsune.com/v1`，目录来自该密钥实际访问的服务。把返回的 `bykitsune/<model-id>` 路由和**网关密钥**交给客户端，不要把上游密钥交给客户端。

## 连接

1. 通过提供商官方渠道取得密钥，确认允许的用途、区域和预算。
2. 添加兼容节点时先核对 HTTPS 主机、路径前缀和协议。**Chat Completions** 与 **Responses API** 要按上游实际支持的接口选择。自建端点配置错误时，先修正地址，不要把密钥发给同名产品的公共 API。
3. 按连接获取目录，核对完整模型 ID 和服务类型。不同密钥可见的模型可能不同；公开 API、转售商和编程套餐的计费也不同。
4. 在客户端用网关密钥进行一次不含敏感信息的小请求，核对[用量](/zh-CN/features/quota-tracking/)与上游记录后再加入组合。

在 1.1.2 发布后的 `master` 上，兼容节点的 **Test All** 只读取目录。超时、限流或目录不完整不等于密钥无效。要核实特定账户，请先保存连接，再用 **Edit Connection → Test Model**。它只在该账户符合条件时发出真实聊天请求，可能计费，不会改用其他密钥。

如果同一 OpenAI 兼容节点下的模型使用不同接口，编辑具体聊天模型的 **Upstream API**，选 **Chat Completions** 或 **Responses API**。选 **Match Chat and Responses clients** 时，这两类请求各走原生接口，其他格式沿用节点默认值。用 **Provider default** 清除覆盖，保存后再测试。这不会改写基址、密钥或其他模型的设置。

若兼容节点只接受流式生成，可打开 **Force streaming upstream**，这会影响该节点下的所有密钥。非流式客户端仍收到一份 JSON；该设置不适用于嵌入。[兼容节点说明](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#providers-that-require-streaming)

不要将提供商密钥放进公开 issue 或提交示例。使用私有的绝对 `DATA_DIR` 并整目录备份；本地存储不意味着所有密钥都已静态加密。

## 费用边界

比较费用时同时核对日期、端点、上下文长度、缓存时长、媒体计费单位和实际交付的速度档位。例如，`reasoning.effort` 控制推理强度，不是 `service_tier`；选择 **Auto** 也不保证按标准档计费。缺少必要费率或 token 明细时，总额仍为未知，不能视作免费。[处理速度](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md)

遇到 `410 model_retired` 时先核对具体产品。Stability AI 的直接图片服务已于 2026 年 12 月 10 日 23:59（美国东部标准时间）退役。Gemini Developer API 的 Veo 3.1 预览模型也已退役。网关不会替你改用另行收费的模型；如需改用 [Gemini Omni 视频生成](/zh-CN/integration/other-tools/)，先确认权限和价格。仅凭视频时长不能推算 token 费用。

压缩效果因任务而异，回退可能产生额外付费尝试。无固定节省或绝不超支保证。ByKitsune 是维护方/赞助方，不是必购服务。见 [用量](/zh-CN/features/quota-tracking/)、[组合](/zh-CN/features/combos/) 和 [安装](/zh-CN/getting-started/installation/)。
