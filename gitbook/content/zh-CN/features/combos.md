# 组合与回退

组合是包含所选模型的命名路由，让客户端使用稳定名称。它不会创建提供商账户、权限或额外额度。

## 创建

1. 连接允许使用的上游并查看启用模型。
2. 在仪表盘 **Combos** 中创建名称不冲突的聊天组合，例如 `my-route`。
3. 按期望的顺序添加完整模型 ID。逐一检查可接收的数据、工具和文档支持、输入与输出上限以及价格。回退时另一个提供商也可能收到请求。
4. 保存后，将组合名用作客户端模型。下面是发往 `/v1/chat/completions` 的请求体：

```json
{
  "model": "my-route",
  "messages": [{ "role": "user", "content": "Hello" }],
  "stream": true
}
```

在 1.1.2 发布后的 `master` 上，先分清两种排序：

- **组合列表**：移动已保存的组合只改变当前浏览器的显示顺序。要把几个组合串起来，选中它们后点 **Group selected**。新草稿按显示顺序引用这些组合，不会复制或覆盖子组合。核对顺序、命名后再点 **Create**。
- **组合编辑器**：勾选成员，或按住 `Shift` 连选，输入移动后的起始位置（从 1 开始），点 **Move selected**，再点 **Save**。所选成员的相对顺序不变。要调整顺序回退的优先级，应在这里改，而不是移动列表中的组合。

## 回退和嵌套

顺序回退不会同时向所有成员发起付费请求。嵌套时，先尝试当前分支内符合条件的成员；只有允许回退且仍有尝试预算时才继续。不要创建循环引用。轮询和 **Fusion** 不按固定优先级依次回退；Fusion 可并行请求多个符合条件的成员，分别产生费用。

一个成员支持大上下文，并不表示其他成员也能处理同一份输入。当前源码可用网关密钥查询 `GET /v1/models/info?id=my-route&kind=llm`，分别核对上下文、输入和输出上限，以及各可用分支共同支持的推理档位。查询不会测试账户；没有公布上限不表示无限，也不会按提示词长度自动换模型。

客户端看到的 `model` 可以仍是 `my-route`。在发布后的 `master` 源码中，若事先启用了请求明细，可用 `x-request-id` 查看 **Usage → Details → Combo path**，确认走过哪些成员。多个实际调用可能分别计费。[路由选择](/zh-CN/features/smart-routing/) · [用量](/zh-CN/features/quota-tracking/)

## 为某个组合保留原始指令

当前 `master` 支持在 **Token Saver** 新建排除规则。例如，若评测组合需要严格的输出格式，可选择该组合，只跳过 Caveman 和 Ponytail，其他组合的 RTK 设置不受影响。内外层命中的排除规则会合并；它们不能启用已关闭的功能，也不会覆盖客户端的停用选择。跳过压缩不等于关闭协议转换。

规则按组合标识关联，改名后仍有效。保存时若出现 409，请重新加载并比较修改；删除被拒绝时先检查父组合、评审模型和能力适配器。不要为改名清空数据库。[Token Saver 范围](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#token-saver-scope) · [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
