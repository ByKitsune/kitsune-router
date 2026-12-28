# Tích hợp Roo

Nếu bản Roo đang dùng hỗ trợ **OpenAI Compatible**, mở cài đặt của Roo và chọn chế độ đó trong **API Provider**. Đây là cách cấu hình thủ công cho giao thức OpenAI. Nếu đang xem hướng dẫn cho Ollama, không dùng lẫn địa chỉ và trường cấu hình của hai giao thức.

Lấy khóa gateway trong **Endpoint → API Keys** và xem danh sách `/v1/models` bằng khóa đó. Chỉ chọn mô hình có khả năng gọi các công cụ bạn cần.

```text
Base URL: http://localhost:20128/v1
API key: khóa Kitsune Router gateway đã cấp
Model: ID bật chính xác hoặc combo đã tạo
```

Nếu muốn dùng `my-route`, hãy [tạo combo](/vi/features/combos/) trước. Đừng dùng cookie trình duyệt hoặc token OAuth của nhà cung cấp làm khóa. Giữ nguyên các hồ sơ khác. Nếu Roo chạy trên máy khác, thay `localhost` bằng [địa chỉ HTTPS được bảo vệ](/vi/deployment/cloud/) của bạn.

Nếu Roo báo 404 tại `/api/chat`, kiểm tra **API Provider** của hồ sơ đang dùng. Ví dụ trên cần **OpenAI Compatible** và gửi Chat đến `/v1/chat/completions`. Trên `master` sau 1.1.2, [giao thức Ollama](/vi/providers/free/) dùng `/v1/api/chat`, không có bí danh `/api/chat` ở gốc. Chỉ chọn giao thức đó khi bản Roo của bạn cho phép gửi đúng đường dẫn và khóa gateway.

## Kiểm tra trước khi cho phép thao tác

- Thử một câu hỏi ngắn không cần công cụ sau khi chấp nhận chi phí. `/api/health` chỉ xác nhận gateway và lưu trữ. Mỗi lượt của tác vụ nhiều bước có thể tính phí.
- Sau đó thử một thao tác chỉ đọc. Nếu chat hoạt động nhưng công cụ bị từ chối, kiểm tra mô hình đã chọn và từng thành viên trong combo có hỗ trợ công cụ, ảnh và tham số gửi kèm hay không. Không tự bỏ tệp để yêu cầu chạy được.
- Nếu luồng bị cắt, không thực thi lệnh gọi có đối số chưa hoàn chỉnh. Kiểm tra tệp đã thay đổi, lệnh đã chạy và mức sử dụng trước khi cho phép Roo tiếp tục. Trên `master` sau 1.1.2, dùng mã yêu cầu để [đối chiếu các lần thử](/vi/troubleshooting/).

[Công cụ khác](/vi/integration/other-tools/) · [Di chuyển cấu hình](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
