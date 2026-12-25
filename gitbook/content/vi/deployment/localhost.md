# Triển khai localhost

Bảng điều khiển và API dùng chung cổng **20128**. Sau khi [cài trình khởi chạy 1.1.2](/vi/getting-started/installation/) bằng Bun 1.4.4 trở lên, chỉ định địa chỉ loopback để máy khác không thể kết nối trực tiếp. Đặt `INITIAL_PASSWORD` mạnh trước lần khởi động đầu.

- Dashboard: `http://localhost:20128/dashboard`
- API: `http://localhost:20128/v1`
- Health: `http://localhost:20128/api/health`
- Dữ liệu: `~/.kitsune-router` hoặc `%APPDATA%\kitsune-router`

```bash
kitsune-router --host 127.0.0.1
```

Từ cửa sổ lệnh khác, chạy `curl http://127.0.0.1:20128/api/health`. Nếu cổng đã có dịch vụ, xác định tiến trình đang dùng cổng trước khi dừng hoặc đổi cổng. `localhost` của máy ảo, container hay dịch vụ chạy ở nơi khác không phải máy đang chạy gateway.

## Chạy dưới trình quản lý dịch vụ

Chỉ dùng lệnh này với **mã nguồn `master` sau 1.1.2** đã dựng xong. Từ gốc kho, cấp các biến bí mật và `DATA_DIR` tuyệt đối bằng môi trường riêng của dịch vụ:

```bash
bun --no-env-file cli/cli.js --foreground --host 127.0.0.1 --no-browser --skip-update
```

Trình quản lý dịch vụ chịu trách nhiệm khởi động lại. Không kết hợp `--foreground` với `--tray`. Khi dừng, gửi tín hiệu kết thúc bình thường để máy chủ có thời gian hoàn tất yêu cầu, ghi mức sử dụng và đóng SQLite.

## Giữ đúng dữ liệu

`DATA_DIR` chỉ định rõ thư mục cần mở và ngăn tự di chuyển. Nếu không đặt, lần chạy đầu có thể sao chép trạng thái đã dừng từ `~/.zenrouter` hoặc `~/.9router` mà không xóa bản gốc. Khi bảng điều khiển trống bất thường, kiểm tra tài khoản hệ điều hành chạy dịch vụ và đường dẫn dữ liệu trước khi tạo tài khoản mới.

Dừng mọi tiến trình ghi và sao lưu cả thư mục, gồm `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/`, `mitm/` và tệp môi trường riêng của dịch vụ. Giữ nguyên khóa, salt và chứng chỉ tin cậy. [Di chuyển và khôi phục](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Truy cập từ xa](/vi/deployment/cloud/).
