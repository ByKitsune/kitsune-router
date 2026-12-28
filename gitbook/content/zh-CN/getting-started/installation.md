# 安装

先运行 `bun --version`，确认使用 **Bun >=1.4.4**。启动器和源码都只支持 Bun，数据库使用内置的 `bun:sqlite`。npm 是包的分发仓库，不再支持通过 Node.js 或 npm 安装和运行网关。

## 已有安装：先备份再升级

如果以前用过 Kitsune Router 或旧版产品（ZenRouter/9Router），请在安装或启动前完成以下步骤。安装钩子也可能初始化数据目录。

1. 记录当前版本或提交、启动方式、运行用户和实际生效的绝对 `DATA_DIR`。停止网关、托盘、辅助进程及所有数据库写入者。
2. 离线备份并验证整个私有目录，包括 `db/data.sqlite` 及其配套文件、`secrets.json`、`machine-id`、`auth/` 和 `mitm/`。另行妥善保存外部配置中的原 `JWT_SECRET`、`API_KEY_SECRET`、`MACHINE_ID_SALT`。控制台导出的数据库不能替代这份备份。
3. 使用原数据路径、挂载和密钥启动新版本。显式 `DATA_DIR` 阻止目录搬迁，但不会跳过数据库升级。未指定时，默认目录为 `~/.kitsune-router`，Windows 为 `%APPDATA%\kitsune-router`。从旧产品搬迁前先看[迁移与回滚](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)。
4. 从旧版升级到 1.1.2 时，启动程序先创建并验证 SQLite 快照，再迁移到 **schema 8**。为快照、WAL 和索引留出空间。若校验失败，请保留原件并排查，不手改版本号或删除锁文件。升级后检查登录、连接、组合和按密钥统计的用量。

schema 8 将用量记录中的客户端密钥改为掩码和稳定标识，不会清除旧备份或加密整个数据库。1.1.2 之后的 `master` 仍使用 schema 8、迁移记录版本 5。升级不会按今天的费率重算既有费用，也不需要为[按密钥查询用量](/zh-CN/features/quota-tracking/)重建数据库。

## 1.1.2 启动器

[GitHub Release v1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) · [版本化安装包](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2)

本机临时运行：

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

也可以全局安装。Bun 只为受信任的包运行生命周期脚本；授权前请审阅启动器的 [`postinstall`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.2/cli/hooks/postinstall.js)，它会准备私有状态和托盘依赖。

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` 只检查生产服务文件是否齐全，不启动网关或验证上游账户。启动器默认可能监听所有网络接口，仅本机访问时保留 `--host 127.0.0.1`。启动后在另一终端访问 `http://127.0.0.1:20128/api/health`，确认服务和存储可用。

停止时在启动它的终端按 `Ctrl+C`，或从托盘退出。不要按端口号终止未知进程。用 `bun pm -g ls` 查看全局安装，`bun remove -g @bykitsune/router` 卸载包；不要删除数据目录。

## 源码运行

要使用正式版之后的修复，请在 JavaScript `master` 工作副本的根目录操作，记录所用提交 SHA。安装依赖时使用已提交的 `bun.lock`；CI 和源码容器使用 Bun 1.4.5。更新源码不会替换已安装的启动器或运行中的容器。已有源码服务请按[源码升级步骤](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation)操作。

**以下命令仅适用于全新安装**（POSIX shell 和 Bun）。`next dev` 不会像启动器一样生成密钥；缺少至少 32 个字符的强 `JWT_SECRET` 会导致登录失败。示例在仓库外创建私有的 `kitsune-router.source.env`，只生成一次。若该文件已存在，先核对其用途和数据路径，不要将其他实例的密钥用于新安装。

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# 运行时密钥保存在仓库和独立构建目录之外。
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

在本机私下查看初始密码 `INITIAL_PASSWORD`。不要输出、提交或用 shell 的 `source` 执行该文件。Bun 会展开未转义的 `$NAME`；原有密钥若包含字面量 `$`，请按[源码安装说明](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout)保留原值。

生产运行时，先停止开发服务器，确认仓库中没有私密的 `.env` 或 `.env.*` 文件。在已设置 `kitsune_env` 的同一终端中执行：

```bash
bun run build
HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js
```

独立服务启动时会切换工作目录，所以 `DATA_DIR` 必须是绝对路径。构建和测试不要使用生产数据库。接下来按[快速开始](/zh-CN/getting-started/quick-start/)检查网关，或查看[容器部署](/zh-CN/deployment/cloud/)。
