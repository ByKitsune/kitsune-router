# VPS 与容器部署

远程 Kitsune Router 是**你管理的**网关，不包含默认托管端点。localhost 指请求所在机器。无需 ByKitsune 账户或固定提供商顺序。

## 源码服务

使用 **Bun >=1.4.4**，从仓库根目录按[安装说明](/zh-CN/getting-started/installation/)用 `bun install --frozen-lockfile` 安装依赖并完成生产构建。将运行时密钥保存在仓库外，使用绝对 `DATA_DIR` 和强 `INITIAL_PASSWORD`。不要把密钥写入公开的服务单元文件或镜像层。只在回环地址监听，并由受控的 HTTPS 入口转发。

## 容器

[GitHub Release 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) 和 [npm 包](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2)已发布，不能据此推断 GHCR 有同名镜像或允许匿名拉取。用部署账户的仓库权限查询目标标签：

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.2
```

确认镜像来源、`linux/amd64` 平台和摘要后，将核实的完整 `sha256:…` 摘要保存到 `KITSUNE_ROUTER_IMAGE_DIGEST`。查询失败时先检查权限和标签，不要改用 `latest`。要运行发布后的修复，需另行核对并构建对应的源码提交。

### 按摘要固定 Compose 镜像

以下示例用于新实例。先在私有环境中设置上述摘要和强 `INITIAL_PASSWORD`，确认 `./data` 是预期的私有目录。已有实例必须沿用原卷及挂载位置。

```yaml
services:
  kitsune-router:
    image: "ghcr.io/bykitsune/kitsune-router@${KITSUNE_ROUTER_IMAGE_DIGEST:?Verify the image digest first}"
    platform: linux/amd64
    stop_grace_period: 20s
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      REQUIRE_API_KEY: "true"
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set a strong dashboard password}
```

在 VPS 上访问 `http://127.0.0.1:20128/api/health`，再确认登录、模型列表和用量。`DATA_DIR` 是**容器内**的绝对路径，默认 `/app/data`。若使用自定义路径，挂载目标也必须一致。升级到 schema 8 前，停止所有写入者并备份整个卷及外部密钥；回滚时恢复与旧程序配套的备份，不能让旧程序直接打开升级后的数据库。[Docker 指南](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md)

## 安全边界

通过防火墙限制入口，启用 HTTPS 和认证，限制上传大小与耗时，并为 SSE 关闭代理缓冲。受信任的本地反向代理须向 `X-Forwarded-For` 追加实际对端地址，不能原样转发客户端提供的值。管理页面和推理 API 分别鉴权，不要公开 Headroom 或 MITM 控制接口。`https://router.example.com/v1` 只是自建地址示例。隧道不会同步数据库或 OAuth 状态。

在 1.1.2 发布后的 `master` 独立服务上，可用 `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` 限制单个进程同时接收的请求体总量。未设置或设为 `0` 时不启用。每个请求按传输字节数计算，`zstd` 另计 8 MiB，`gzip` 或 `x-gzip` 另计 256 KiB。直到响应结束或连接关闭才释放这部分预算，长时间输出的流也会占用预算。预算不足时返回 `503` 和 `Retry-After: 1`。这不是进程内存上限，也不能替代反向代理的单次上传限制。

若 `master` 源码服务频繁断流，先定位所处阶段。`KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS` 只管相邻请求间的空闲时间，`KITSUNE_ROUTER_MAX_CONNECTING_PER_ORIGIN` 限制同一上游同时新建的连接数；流式请求及 MiniMax Code 等待上游响应头的时间分别由 `KITSUNE_ROUTER_STREAM_HEADERS_TIMEOUT_MS` 和 `KITSUNE_ROUTER_MINIMAX_CODE_HEADERS_TIMEOUT_MS` 调整。这些都不是正在输出的流的总时限。修改进程环境后重启，另查反向代理超时。[运维](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#transport-budgets) · [迁移](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)

若多个 OAuth 连接集中到期，可用 `KITSUNE_ROUTER_BACKGROUND_REFRESH_MAX_PER_MINUTE` 限制每个进程每分钟启动的后台刷新次数，或用 `KITSUNE_ROUTER_BACKGROUND_REFRESH_JITTER_SECONDS` 将刷新时间随机提前。两项均为可选设置，不改变请求期间的刷新行为，也不延长令牌有效期。

## 提供商中继

在控制台打开 **Proxy pools → Deploy Relay** 并选择托管平台。要使用内置提供商目录，请将 **Additional HTTPS origins** 留空。自定义或区域端点可额外填写最多 32 个完整的 HTTPS 源。若要将中继限制在指定列表内，请选择 **Custom origins only**。旧中继要使用自动模式，请部署并测试新的中继，然后将它分配给提供商连接。 [中继配置](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/OPERATIONS.md#network-workspace-and-managed-relays)
