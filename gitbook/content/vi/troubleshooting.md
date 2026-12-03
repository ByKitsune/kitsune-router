# Khắc phục sự cố

**Kitsune Router 1.1.0**. Trước khi cài, hãy kiểm tra thẻ phát hành, phiên bản gói npm và thẻ ảnh container. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [`ghcr.io/bykitsune/kitsune-router:1.1.0`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.0/DOCKER.md)

Thu thập version/SHA hiện tại, `DATA_DIR` tuyệt đối, route và lỗi đã xóa secret. Không xóa trạng thái, thay toàn config hay lộ key vì đổi tên.

## Startup và di chuyển

- Chạy `npm view @bykitsune/router@1.1.0 dist.integrity` để kiểm tra gói trong registry đã cấu hình.
- Chạy `docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.0` để kiểm tra digest và nền tảng với quyền truy cập registry hiện tại.
- Node cũ: >=22.19.0; migration cần snapshot SQLite native Node/Bun hỗ trợ, không raw-copy không an toàn.
- Cổng bận: API/dashboard cùng 20128. Xác định chủ và dừng nhẹ nhàng, không `pkill`/`kill -9` diện rộng.
- Trạng thái trống: kiểm tra path/mount `/app/data`; `DATA_DIR` rõ ràng không được tự chuyển.
- Bị từ chối migration: dừng nguồn/helper, kiểm tra an toàn, integrity, ownership, target. Không xóa lock mù quáng. [Hướng dẫn](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
- Linux hạn chế: production vẫn fail-closed nếu ownership same-UID không đọc được. Test cô lập không cho phép migration non-root chung. Sau dừng/backup, dùng `DATA_DIR` giữ nguồn không chuyển hoặc nhờ review đặc quyền; không bỏ qua permission. Smoke UID 65534 giới hạn không chứng minh hỗ trợ chung hay tag cuối.

## Client

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Khóa gateway, không refresh token. OpenAI dùng `/v1`; Claude Code origin; Codex TOML `kitsunerouter`/Responses. Lệnh `kitsune-router`; giữ cài đặt khác.

404/410 kiểm tra model; 429/503 tôn trọng reset/retry/cancel. Tài liệu/tham số không hỗ trợ cần thay đổi tường minh, không bỏ âm thầm. Giá chưa rõ không miễn phí, estimate không phải hóa đơn. Không đính thư mục, `.env`, key, chứng chỉ. [Issue](https://github.com/ByKitsune/kitsune-router/issues) cần tái hiện tối thiểu đã ẩn dữ liệu. [Vận hành](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md).
