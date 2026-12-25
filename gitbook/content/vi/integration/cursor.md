# Tích hợp Cursor

## Dùng Cursor để gọi Kitsune

Trong **Settings → Models**, kiểm tra tài khoản và bản Cursor có cho dùng địa chỉ API OpenAI tùy chỉnh không. Tính năng đi qua máy chủ Cursor không truy cập được `localhost` của bạn. Chỉ cấu hình nếu bạn cho phép dịch vụ đó nhận khóa gateway và xử lý dữ liệu gửi đi.

Thiết lập [điểm truy cập HTTPS có xác thực](/vi/deployment/cloud/) và cấp khóa gateway riêng cho Cursor. Ví dụ sau dùng tên miền minh họa; thay bằng địa chỉ bạn vận hành.

```text
Base URL: https://router.example.com/v1
API key: khóa gateway dành cho Cursor
Model: ID chính xác từ /v1/models hoặc combo đã tạo
```

Chọn **Add Custom Model** nếu cần nhập ID. Nếu không kết nối được, kiểm tra tên miền, chứng chỉ, đường dẫn `/v1` và khả năng truy cập API từ bên ngoài. Không công khai bảng điều khiển, không tắt xác thực và không dán cookie hoặc token phiên Cursor vào ô khóa gateway. Một lượt thử có thể mất phí.

## Dùng Cursor làm nhà cung cấp

Đây là chiều kết nối ngược lại. Việc chọn Cursor trong **Providers** không cấu hình trình soạn thảo ở trên. Tuyến AgentService dùng HTTP/2 và không tự chuyển sang kết nối trực tiếp nếu proxy hoặc relay bắt buộc không được hỗ trợ.

Trên `master` sau 1.1.2, giữ `x-request-id` nếu luồng kết thúc bất thường. Với lệnh gọi công cụ, ứng dụng khách phải thực thi công cụ đã được cho phép và gửi kết quả đúng ID ở lượt sau. Không coi lỗi giao thức là kết quả thành công hoặc tự chạy lại công cụ đã có tác dụng phụ. Nếu nhận `unsupported_parameter`, chọn tuyến hỗ trợ tùy chọn đó hoặc sửa yêu cầu một cách có chủ đích.

[Hợp đồng Cursor](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md#cursor-agentservice-input-and-tool-handoff) · [Công cụ khác](/vi/integration/other-tools/) · [Khắc phục](/vi/troubleshooting/).
