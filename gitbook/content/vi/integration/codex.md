# Tích hợp Codex CLI

Codex CLI dùng giao thức **Responses** với URL cơ sở kết thúc bằng `/v1`. Tên nhà cung cấp tùy chỉnh là **`kitsunerouter`**, khác lệnh `kitsune-router`. Chọn mô hình đang bật hoặc [tạo combo](/vi/features/combos/) `my-route` trước khi dùng ví dụ.

## Cấu hình

Gộp các mục sau vào `~/.codex/config.toml`, giữ các nhà cung cấp và vai trò khác. Đặt hai trường đầu ở cấp cao nhất, trước các bảng TOML. Nếu dùng `CODEX_HOME`, trỏ Codex và tiến trình gateway cấu hình CLI đến cùng thư mục hiện có.

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Đặt `KITSUNE_ROUTER_API_KEY` trong môi trường của Codex bằng khóa **gateway** đã cấp. `env_key` là tên biến chứ không phải giá trị khóa. Không chép token OAuth của nhà cung cấp, cookie trình duyệt hay nội dung `auth.json` vào đó. Với gateway từ xa, dùng URL HTTPS do bạn quản lý.

Mẫu trong **CLI Tools → Codex** có thể ghi trực tiếp tiêu đề `Authorization` vào TOML. Giữ kín cả tệp lẫn bản sao lưu. Chỉ dùng lại thông tin xác thực đã lưu cho cùng địa chỉ. Nếu đổi địa chỉ mà bị từ chối, chọn đúng khóa mới; không xóa `auth.json` hoặc thay toàn bộ thư mục cấu hình.

## Chọn đúng mô hình

Danh sách tích hợp trong Codex có thể khác `/v1/models` của gateway. Nếu không thấy combo trong trình chọn, chỉ định `model` trong TOML hoặc chạy `codex --model my-route`. Mỗi lượt thật có thể bị tính phí. Với GPT-6.3 Astra, `cx/gpt-6.3-astra` dùng tài khoản Codex, còn `openai/gpt-6.3-astra` dùng API OpenAI. Quyền truy cập và hóa đơn của hai sản phẩm khác nhau.

Nếu gói ChatGPT không hỗ trợ mô hình, chọn tuyến mà tài khoản được phép dùng. Nếu cần gửi PDF, kiểm tra một tuyến hỗ trợ tài liệu thay vì giả định kết nối Codex có mọi khả năng của API OpenAI. Khi luồng Responses bị ngắt sau khi đã nhận yêu cầu, đối chiếu [mức sử dụng](/vi/features/quota-tracking/) trước khi gọi lại. Trên `master` sau 1.1.2, có thể [tra từng lần thử bằng mã yêu cầu](/vi/troubleshooting/).

[Tham khảo Codex](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#codex-cli) · [Tốc độ](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md) · [Di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
