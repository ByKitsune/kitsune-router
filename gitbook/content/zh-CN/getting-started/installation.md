# 安装

启动器要求 **Node.js >=22.19.0**。

**Kitsune Router 1.1.1**. 安装前请核对发布标签、npm 包版本和容器镜像标签。 [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

## 1.1.1 启动器

```bash
npx @bykitsune/router@1.1.1 --host 127.0.0.1
# 或：
npm install -g @bykitsune/router@1.1.1
kitsune-router --host 127.0.0.1
```

检查安装使用 `npm ls -g @bykitsune/router`；卸载使用 `npm uninstall -g @bykitsune/router`，不需要删除数据。

启动器默认可能监听所有网络接口；仅本地使用时添加 `--host 127.0.0.1`，用 `kitsune-router --help` 查看选项。本地优先不是网络隔离保证。

## 源码运行

在已确认规范仓库或现有工作副本的根目录执行，不存在 `app/` 子目录。

以下仅为**全新**安装生成一次私有 `kitsune-router.source.env` 密钥（POSIX shell/Bun）。`next dev` 不运行启动器生成；缺少至少 32 字符强 `JWT_SECRET` 会登录失败。升级须按 [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) 保留已有有效 JWT/API/身份秘密与绝对 `DATA_DIR`。其他公开示例值也仅在全新安装时替换；不提交或输出 `kitsune-router.source.env`。

从源码开发和生产运行请使用 Bun。 [使用 Bun 从源码安装](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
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

生产源码方式使用 `bun run build` 后 `HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js`；`DATA_DIR` 必须是绝对路径。对外开放前设置强 `INITIAL_PASSWORD`。

默认状态为 `~/.kitsune-router` 或 Windows `%APPDATA%\kitsune-router`。活跃数据库是 `db/data.sqlite`，不是 `db.json`；保留密钥、身份和证书。旧版本须停止后整目录备份；显式 `DATA_DIR` 不搬迁。见 [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)、[Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md) 和 [快速开始](/zh-CN/getting-started/quick-start/)。此文档不证明当前测试/构建通过。
