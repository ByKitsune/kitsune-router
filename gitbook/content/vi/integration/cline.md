# Tích hợp Cline

Để gửi yêu cầu qua Kitsune, chọn **OpenAI Compatible** trong Cline. Đăng nhập trực tiếp vào dịch vụ khác có thể bỏ qua gateway. Trong **Endpoint → API Keys**, cấp một khóa riêng cho Cline; không dùng cookie trình duyệt hay khóa của nhà cung cấp.

## Cấu hình trong trình soạn thảo

Với bản Cline yêu cầu URL cơ sở tương thích OpenAI, nhập:

```text
Base URL: http://localhost:20128/v1
API key: khóa gateway đã cấp
Model ID: model bật hoặc combo đã cấu hình
```

Kiểm tra cả **Plan** và **Act** nếu bạn cấu hình riêng hai chế độ. Khi chỉ một chế độ báo 404, đối chiếu ID và đường dẫn thực tế với `/v1/models` và `/v1/chat/completions`. Đảm bảo `/v1` chỉ xuất hiện một lần.

Nếu bạn còn chọn Cline hoặc Cline Pass **làm nhà cung cấp** trong Kitsune, đó là một kết nối khác với cấu hình trình soạn thảo. Trên `master` sau 1.1.2, gateway đọc phản hồi Chat được bọc trong `success` và `data`, kể cả số token đến ở cuối luồng. Khi lớp ngoài báo `success: false`, đừng chạy công cụ chỉ vì `data` có nội dung. Kiểm tra [mức sử dụng](/vi/features/quota-tracking/) trước khi thử lại.

## Cấu hình Cline CLI trên máy chạy gateway

Trong **CLI Tools → Cline**, chọn địa chỉ, khóa và mô hình. Sao lưu `~/.cline/data/globalState.json` và `~/.cline/data/secrets.json` trước khi áp dụng. Mẫu cho CLI đặt cả Plan và Act thành `openai` và lưu `openAiBaseUrl` **không có `/v1` ở cuối**. Khóa nằm trong `secrets.json`, không phải trong `globalState.json`. Không chia sẻ tệp bí mật hoặc ảnh chụp mẫu có khóa.

Nếu Cline và gateway ở hai máy khác nhau, dùng **Manual Config** trên máy chạy Cline và URL HTTPS bạn quản lý. `localhost` không trỏ về máy chủ từ xa. Đừng coi thao tác đặt lại mẫu là khôi phục bản sao cấu hình trước đó.

Khi đã đồng ý với chi phí, thử một yêu cầu ngắn không chứa mã riêng. Kiểm tra kết quả trước khi cho phép Act thực thi công cụ. Nếu mất kết nối giữa chừng, xem thao tác nào đã chạy và mức sử dụng đã ghi trước khi tiếp tục. [Hướng dẫn tích hợp](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Khắc phục](/vi/troubleshooting/).
