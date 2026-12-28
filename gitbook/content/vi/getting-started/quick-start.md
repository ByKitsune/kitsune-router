# Bắt đầu nhanh

Các lệnh dưới đây chạy [bản phát hành 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) trên máy cá nhân. Gói này không bao gồm các thay đổi sau đó trên `master`. Nếu đã có dữ liệu, hãy [dừng và sao lưu trước khi nâng cấp](/vi/getting-started/installation/).

Cài **Bun 1.4.4 trở lên**. Lần đầu, đặt `INITIAL_PASSWORD` mạnh trong môi trường riêng trước khi chạy:

```bash
bun --version
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

## Thiết lập

1. Mở `http://127.0.0.1:20128/dashboard` và đăng nhập. Mật khẩu và cookie của trình duyệt dùng để quản trị.
2. Trong **Providers**, kết nối dịch vụ bạn được phép dùng. Chỉ nhập khóa nhà cung cấp tại kết nối đó hoặc dùng quy trình OAuth chính thức. Với Gemini CLI và Antigravity, hãy đọc [cảnh báo đình chỉ tài khoản và yêu cầu chấp thuận](/vi/providers/subscription/) trước khi chọn OAuth.
3. Trong **Endpoint → API Keys**, sao chép một khóa gateway đang hoạt động hoặc tạo khóa riêng cho công cụ. Lưu khóa trong biến `KITSUNE_ROUTER_API_KEY` của ứng dụng khách. Tên biến không tự tạo khóa.
4. Chạy các lệnh sau trong môi trường của ứng dụng khách để kiểm tra gateway và xem danh sách mô hình. Chưa cần gửi yêu cầu suy luận.

```bash
curl http://127.0.0.1:20128/api/health
curl http://127.0.0.1:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

`/api/health` chỉ kiểm tra gateway và bộ nhớ lưu trữ. Nếu `/v1/models` trả 401, kiểm tra khóa gateway trong đúng tiến trình khách. Nếu thiếu mô hình, kiểm tra kết nối và loại dịch vụ trong **Providers**. Danh sách không cam kết tài khoản có quyền gọi từng mô hình.

Dùng đúng ID được trả về hoặc [tạo combo](/vi/features/combos/) trước khi dùng tên như `my-route`. Với [Codex](/vi/integration/codex/) và công cụ tương thích OpenAI, đặt URL cơ sở là `http://127.0.0.1:20128/v1`; [Claude Code](/vi/integration/claude-code/) tự thêm `/v1/messages`. Khi cần định danh nhà cung cấp tùy chỉnh, dùng `kitsunerouter`, không phải tên lệnh `kitsune-router`.

**Lần thử mô hình thật có thể mất phí.** Chỉ gửi nội dung không nhạy cảm sau khi đã kiểm tra điều khoản và đồng ý với chi phí. Nếu kết nối bị ngắt, đối chiếu [lịch sử sử dụng](/vi/features/quota-tracking/) và tài khoản nhà cung cấp trước khi gửi lại.

**Nếu bạn tự dựng `master` sau 1.1.2:** trong **Edit Connection**, **Test Connection** kiểm tra kết nối, không xác nhận quyền suy luận. Muốn thử đúng một tài khoản đủ điều kiện, nhập ID mô hình chat **không kèm tiền tố của gateway** vào **Chat Model ID (optional)** rồi bấm **Test Model**. Đây là yêu cầu thật trên kết nối đã lưu, có thể mất phí và không chuyển sang tài khoản khác. Khi quay lại ứng dụng khách, dùng lại ID đầy đủ từ `/v1/models`.
