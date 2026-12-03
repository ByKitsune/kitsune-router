# Bắt đầu nhanh

**Kitsune Router 1.1.0**. Trước khi cài, hãy kiểm tra thẻ phát hành, phiên bản gói npm và thẻ ảnh container. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

**Your models. Your routes.** Launcher npm cần Node.js 22.19.0 trở lên. Dùng Bun khi chạy từ mã nguồn.

**Ghi chép lịch sử của 1.0.2; không xác định trạng thái của 1.0.6:** **Container 1.0.2 đã xuất bản private, pull ẩn danh còn chờ, npm bị chặn.** Runtime giữ `65c8b97d`. Dùng [mã nguồn](/vi/getting-started/installation/) hoặc [truy cập container private được phép](/vi/deployment/cloud/). Các lệnh của 1.0.2 yêu cầu xuất bản/readback **npm** thành công, với Node.js >=22.19.0; xuất bản container không đồng nghĩa với xuất bản launcher npm.

```bash
npx @bykitsune/router@1.1.0
```

## Thiết lập

1. Đặt `INITIAL_PASSWORD` mạnh trong môi trường riêng, mở `http://localhost:20128/dashboard`.
2. Kết nối upstream được phép qua OAuth/API key. Gateway không cấp gói thuê bao hay quota vô hạn.
3. Tạo/sao chép khóa gateway và giữ trong biến client `KITSUNE_ROUTER_API_KEY`. Biến không tự tạo khóa.
4. Chọn model thật sự có trong danh mục hoặc tạo combo ví dụ `my-route`.

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Health chỉ kiểm tra gateway/lưu trữ, không xác nhận quyền upstream. Base OpenAI-compatible `http://localhost:20128/v1`. Khóa provider **`kitsunerouter`**, lệnh **`kitsune-router`**. Xem [Codex](/vi/integration/codex/) và [Claude Code](/vi/integration/claude-code/).

Trước nâng cấp, dừng gateway/helper cũ, sao lưu cả thư mục riêng và đọc [di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). Không thay volume bằng bản trống hoặc đổi salt/chứng chỉ chỉ vì tên mới.
