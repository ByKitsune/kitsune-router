# Continue 集成

按[快速开始](/zh-CN/getting-started/quick-start/)连接上游，取得网关密钥和聊天路由 ID。对于使用 `~/.continue/config.yaml` 的版本，在 **CLI Tools → Continue** 选择密钥和模型，将生成的条目合并到现有的 `models` 列表。不要替换整个文件或重复添加顶层 `models`。

| 字段 | 填写内容 |
| --- | --- |
| `name` | 便于在 Continue 中辨认的显示名称 |
| `provider` | `openai`，用于 OpenAI 兼容协议，不是启动命令 `kitsune-router` |
| `apiBase` | `http://localhost:20128/v1`，远程时换成自己的认证 HTTPS 地址 |
| `apiKey` | 已签发的网关密钥，不是上游 OAuth 令牌 |
| `model` | `/v1/models` 返回的完整 ID，或已创建的组合名 |

先备份原文件并保护含密钥的配置。若安装版本使用其他配置方式，请按 [Continue 配置参考](https://docs.continue.dev/reference)选择相应格式。

## 聊天正常，索引却失败

聊天、嵌入和自动补全要分别选择支持相应用途的模型。用保存了网关密钥的客户端变量查询嵌入目录：

```bash
curl http://localhost:20128/v1/models/embedding \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

`/v1/models/embedding` 是目录，实际嵌入请求发往 `/v1/embeddings`。不要把聊天组合直接填到嵌入角色。先用一段非敏感文本验证目标模型，确认代码可以发送到该上游后再索引整个项目，避免大量重复的付费请求。`/api/health` 不验证模型权限。

例如，若 1.1.2 发布后的 `master` 列出 `nvidia/nvidia/nemotron-3.5-embed-8b`，请保留两层 `nvidia`。这个模型要求索引代码片段时传 `input_type: "passage"`，检索时传 `input_type: "query"`。如果所用 Continue 版本无法区分这两种请求，请选兼容的嵌入模型。更换模型后重新建立索引，不要沿用旧模型的向量。

[完整集成](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [故障排查](/zh-CN/troubleshooting/)
