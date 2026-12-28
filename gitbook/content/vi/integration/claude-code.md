# Tích hợp Claude Code

Chọn mô hình hỗ trợ Messages hoặc [tạo combo](/vi/features/combos/) `my-route` trước. Trong **Endpoint → API Keys**, lấy khóa gateway đang hoạt động và lưu vào biến `KITSUNE_ROUTER_API_KEY` của phiên chạy Claude Code. Không dùng cookie đăng nhập, khóa Anthropic hay token OAuth của nhà cung cấp.

## Biến client

Claude Code tự thêm `/v1/messages`. Đặt URL cơ sở **không có `/v1` ở cuối**. Nếu dùng proxy ngược, giữ đường dẫn phía trước, chẳng hạn `https://router.example.com/team`. Chỉ dùng địa chỉ HTTPS do bạn quản lý. Khởi động phiên có thể gửi yêu cầu tính phí.

```bash
export ANTHROPIC_BASE_URL="http://localhost:20128"
export ANTHROPIC_AUTH_TOKEN="$KITSUNE_ROUTER_API_KEY"
claude --model my-route
```

## Hồ sơ và khóa đã lưu

**CLI Tools → Claude Code** ghi các biến vào `env` của `~/.claude/settings.json`. Sao lưu tệp trước khi thay đổi. Nếu dùng hồ sơ khác, đặt cùng đường dẫn tuyệt đối `CLAUDE_CONFIG_DIR` cho Claude Code và tiến trình gateway thao tác trên máy đó. Claude Desktop dùng cấu hình khác.

Trên `master` sau 1.1.2, bảng điều khiển có thể dùng lại token đã lưu cho cùng điểm cuối. Khi đổi sang địa chỉ tùy chỉnh, chọn rõ khóa dành cho địa chỉ đó. Nếu gặp 409 vì hồ sơ đang chứa `ANTHROPIC_API_KEY` hoặc `ANTHROPIC_CUSTOM_HEADERS` của dịch vụ khác, dùng hồ sơ riêng thay vì chuyển tiếp thông tin đó sang đích mới.

## Vì sao số token trước và sau khi gửi khác nhau?

Trên `master` sau 1.1.2, `POST /v1/messages/count_tokens` trả tiêu đề `x-kitsune-router-token-count: local-text-estimate`. Gateway ước tính tại chỗ từ văn bản, chỉ dẫn hệ thống, khai báo và dữ liệu công cụ, không gửi yêu cầu đếm đến nhà cung cấp. Phép tính không bao gồm phần dữ liệu mã hóa của ảnh hoặc tệp đính kèm. Đừng dùng con số này để suy ra phí, lượng token được lưu đệm hay khả năng vừa cửa sổ ngữ cảnh.

## Không thấy tuyến trong `/model`?

`CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` cho phép Claude Code truy vấn `/v1/models`, nhưng danh sách hiển thị lọc theo ID chứa `claude` hoặc `anthropic`. Với tên khác, dùng `claude --model my-route` hoặc bí danh đã tạo. Nếu mô hình từ chối tài liệu hay tham số, kiểm tra khả năng của từng tuyến trước khi thử lại. [Tham khảo](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#claude-code) · [Di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
