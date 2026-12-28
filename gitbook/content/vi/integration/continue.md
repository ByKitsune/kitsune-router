# Tích hợp Continue

Trong Continue cho VS Code, mở `~/.continue/config.yaml`. Thêm mục dưới đây vào danh sách `models` hiện có, không tạo thêm khóa `models:` thứ hai. Giữ nguyên tên, phiên bản, schema, nhà cung cấp và thiết lập ngữ cảnh khác. Thay `my-route` bằng ID chính xác từ `/v1/models` hoặc [tạo combo](/vi/features/combos/) có tên đó.

```yaml
  - name: "Kitsune Chat"
    provider: openai
    model: "my-route"
    apiBase: "http://localhost:20128/v1"
    apiKey: ${{ secrets.KITSUNE_ROUTER_API_KEY }}
    roles: [chat]
```

`provider: openai` chọn bộ kết nối tương thích OpenAI của Continue; không thay bằng tên lệnh `kitsune-router` hoặc ID `kitsunerouter` dùng trong công cụ khác. Đặt `KITSUNE_ROUTER_API_KEY` trong kho bí mật của Continue, chẳng hạn `~/.continue/.env`, với giá trị là khóa **gateway** đã cấp. Không dùng cookie quản trị hoặc khóa nhà cung cấp. Nếu gặp 401, kiểm tra xem cấu hình của dự án có ghi đè giá trị chung hay không. [Cách Continue đọc bí mật](https://docs.continue.dev/guides/configuring-models-rules-tools#working-with-secrets).

## Khi chat chạy được nhưng tính năng khác lỗi

Ví dụ chỉ bật `chat`. Cấu hình riêng `embed` hoặc `autocomplete` với mô hình phù hợp. Với `embed`, kiểm tra `/v1/models/embedding` và quyền dùng dịch vụ trước khi lập chỉ mục. Lập chỉ mục có thể gửi nội dung nhiều tệp và phát sinh phí; chỉ làm sau khi được phép. Không khai báo `tool_use` hay `image_input` chỉ để bỏ qua lỗi của một tuyến không hỗ trợ.

Nếu Continue báo 400 ở trường `input_type` khi dùng **NVIDIA Nemotron 3.5 Embed 8B** trên `master` sau 1.1.2, kiểm tra dữ liệu mà bộ kết nối gửi tới `/v1/embeddings`. Tuyến này cần `passage` cho đoạn mã đưa vào chỉ mục và `query` cho câu truy vấn. Nếu bộ kết nối không thể phân biệt hai trường hợp, chọn mô hình embedding phù hợp khác thay vì dùng một giá trị cố định cho cả hai.

Nếu Continue chạy trong môi trường phát triển từ xa, `localhost` trỏ đến môi trường đó. Dùng URL HTTPS của bạn kết thúc bằng `/v1` nếu gateway ở máy khác. [Tham chiếu YAML](https://docs.continue.dev/reference) · [Hướng dẫn tích hợp](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Khắc phục](/vi/troubleshooting/).
