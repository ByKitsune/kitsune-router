# Cline 集成

Kitsune Router 可通过 OpenAI-compatible 端点服务 Cline。使用已安装版本的设置格式；原生上游登录可能绕过网关。

## 连接

先按[快速开始](/zh-CN/getting-started/quick-start/)取得网关密钥，以及 `/v1/models` 返回的聊天模型 ID 或已创建的组合。根据配置入口选择基址：

- **本机 CLI 预设**：打开 **CLI Tools → Cline**，选择端点、网关密钥和模型。先备份 `~/.cline/data/globalState.json` 和 `~/.cline/data/secrets.json`。预设会同时修改 Plan 和 Act，保存的 `openAiBaseUrl` 不含末尾的 `/v1`。`secrets.json` 含密钥，不要提交或截图。
- **手动配置扩展**：选择 **OpenAI Compatible**。若该版本要求填写完整 OpenAI API 基址，使用下面的值；若它自行追加 `/v1`，则只填源站。目标请求路径应为 `/v1/chat/completions`，而非 `/v1/v1/chat/completions`。

```text
Base URL: http://localhost:20128/v1
API key: 已签发的网关密钥
Model ID: 从网关复制的完整路由 ID
```

## Plan 能用，Act 却失败

先比较两个模式的提供商和模型。预设中的提供商值为 `openai`，不要替换成启动命令 `kitsune-router`。如果两者原本使用不同模型，先审阅手动配置再决定是否应用预设。

用不含源码秘密的短消息检查 Plan，再用只读工具检查 Act。模型能聊天不等于支持工具和图片。如果流在工具参数传完前中断，请先确认操作是否已执行，避免重复写入。远程扩展主机上的 `localhost` 指扩展主机；跨主机连接请使用自己的认证 HTTPS 服务。[客户端示例](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [故障排查](/zh-CN/troubleshooting/)
