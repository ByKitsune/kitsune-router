# 本地部署

仪表盘和 API 共用端口 **20128**。仅供本机使用时，显式绑定 `127.0.0.1`。如果机器上已有网关或旧版数据，先按[安装与升级](/zh-CN/getting-started/installation/)停服备份，再运行启动器。

## 本机地址

用 **Bun >=1.4.4** 启动已发布的 1.1.2：

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

- 仪表盘：`http://localhost:20128/dashboard`
- API 基址：`http://localhost:20128/v1`
- 健康检查：`http://localhost:20128/api/health`
- 默认状态：`~/.kitsune-router` 或 `%APPDATA%\kitsune-router`

先检查 `/api/health`，再按[快速开始](/zh-CN/getting-started/quick-start/)用网关密钥查看模型。健康检查不验证上游权限。即使网关仅监听回环地址，推理请求仍会发往所选上游。需要远程访问时请先设置强密码，再配置[带认证的 HTTPS 入口](/zh-CN/deployment/cloud/)。

## 固定数据位置

全局安装启动器后，如需沿用已有目录，可将下例路径替换为其真实绝对路径。先停止原进程，不要同时启动两个实例。

```bash
DATA_DIR=/absolute/private/path kitsune-router --host 127.0.0.1
```

显式 `DATA_DIR` 优先，不搬迁目录；未指定时可以从已停止的 `~/.zenrouter` 或 `~/.9router` 验证复制，保留原件，不覆盖现有目标。数据库升级仍会执行。使用启动器或 `Ctrl+C` 正常停止，确认退出后再备份整个目录，包括 SQLite、密钥、`machine-id`、`auth/` 和 `mitm/`。保留原加密盐和信任根，详见[迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)。

## 使用服务管理器运行源码

1.1.2 发布后的 `master` 支持前台运行。在仓库根目录完成生产构建，向服务进程提供原有的绝对 `DATA_DIR` 和密钥，然后使用：

```bash
bun --no-env-file cli/cli.js --foreground --host 127.0.0.1 --no-browser --skip-update
```

此模式不启动托盘或菜单，重启由服务管理器负责，不要再加 `--tray`。端口冲突时先核对占用者。关闭服务时应留出时间让请求结束、用量落盘和 SQLite 关闭；默认应用期限为 15 秒，服务管理器至少再多留 5 秒。[运行参数](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#transport-budgets)

如果不希望启动器和仪表盘查询新版本，在服务环境中设置 `KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1`。仍可查看本地版本；这个开关不会阻止上游请求或模型目录刷新。

若已启用请求文件日志，可给 `KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES` 设置正整数，限制当前进程在 `DATA_DIR/logs` 下写入的日志总量。首次计算会包含已有文件。留空不设上限，设为 `0` 则停止写入新文件。网关不会自动删除旧日志；手动清理后重启服务。多进程共用目录时，另设文件系统配额。
