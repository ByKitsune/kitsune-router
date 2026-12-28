# Khắc phục sự cố

Ghi lại phiên bản gói hoặc commit `master`, thời điểm, ID tuyến, mã HTTP và `x-request-id` của gateway nếu có. **Nếu đã nhận một phần kết quả hoặc không rõ tác vụ đã được nhận chưa, đừng gửi lại ngay.** Kiểm tra trạng thái tác vụ và chi phí ở nhà cung cấp trước.

## Startup và di chuyển

- **Không chạy được:** dùng `bun --version` để kiểm tra Bun 1.4.4 trở lên. Với gói 1.1.2 cài toàn cục, chạy `bun pm -g ls` rồi `kitsune-router --check-install`. Nếu thiếu tệp máy chủ, [cài lại đúng gói hoặc dựng lại từ mã nguồn](/vi/getting-started/installation/) mà không xóa dữ liệu. Với Docker, [kiểm tra thẻ, nền tảng và digest](/vi/deployment/cloud/) riêng.
- **Cổng bận:** API và bảng điều khiển dùng chung cổng 20128. Xác định tiến trình giữ cổng, dừng đúng dịch vụ bằng cách thông thường hoặc chọn cổng khác. Không dừng hàng loạt tiến trình.
- **Không đăng nhập được vào bảng điều khiển:** bản chạy từ mã nguồn cần `JWT_SECRET` mạnh, ít nhất 32 ký tự. Kiểm tra tệp môi trường có được nạp không. Khi nâng cấp, giữ nguyên bí mật cũ. Đăng nhập lại sau khi đổi mật khẩu hoặc khôi phục cơ sở dữ liệu.
- **Mất danh sách tài khoản:** kiểm tra `DATA_DIR` tuyệt đối và volume thật gắn vào `/app/data` hoặc đường dẫn tùy chỉnh. Nếu chỉ định `DATA_DIR`, gateway không tự chuyển dữ liệu từ thư mục khác. Không tạo trạng thái mới đè lên bản cũ.
- **Chuyển đổi bị từ chối:** dừng cả gateway cũ và các tiến trình phụ trợ, sao lưu đầy đủ rồi kiểm tra dung lượng, tính toàn vẹn, quyền sở hữu và thư mục đích. Không xóa tệp khóa hoặc WAL. Trên Linux bị hạn chế quyền, nếu không xác minh được tiến trình cùng UID, hãy giữ dữ liệu tại chỗ bằng `DATA_DIR` tuyệt đối sau khi dừng và sao lưu, hoặc nhờ quản trị viên kiểm tra. [Hướng dẫn di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).

## Client

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

`/api/health` trả 503 khi bộ nhớ lưu trữ không đáp ứng. Nếu kiểm tra này thành công nhưng `/v1/models` trả 401, kiểm tra biến `KITSUNE_ROUTER_API_KEY` của máy khách chứa khóa gateway còn hoạt động. Không dùng mật khẩu, cookie trình duyệt hay token của nhà cung cấp. [Claude Code](/vi/integration/claude-code/) tự thêm `/v1/messages`; [Codex](/vi/integration/codex/) dùng `/v1` và `wire_api = "responses"`.

| Triệu chứng | Việc cần làm |
| --- | --- |
| 400, `unsupported_parameter` | Xem vị trí trường bị từ chối. Sửa yêu cầu hoặc chọn tuyến hỗ trợ tài liệu, công cụ hay tham số đó. Không tự bỏ nội dung hoặc tăng giới hạn trả phí. |
| 401/403 tại nhà cung cấp | Phân biệt khóa bị thu hồi, yêu cầu xác minh, chính sách tổ chức, nội dung bị từ chối và lỗi relay. Chỉ đăng nhập lại khi cần. Không đổi tài khoản để lách hạn chế. Với Gemini CLI hoặc Antigravity, đọc [cảnh báo OAuth](/vi/providers/subscription/). |
| 404/410 | So sánh ID và loại dịch vụ với danh mục của đúng kết nối, kiểm tra lịch ngừng cung cấp. Một tài khoản không có quyền không có nghĩa mô hình đã bị ngừng trên toàn hệ thống. |
| 415 khi gửi JSON nén trên `master` sau 1.1.2 | Kiểm tra `Content-Encoding` ở cả máy khách và proxy. Gửi JSON không nén hoặc dùng một lớp `gzip`, `x-gzip` hay `zstd`. Cửa sổ giải nén `zstd` không được vượt quá 8 MiB. Không chồng nhiều lớp nén. |
| 429/503 khi suy luận | Kiểm tra hạn mức, số dư, kết nối bị tạm dừng và thời điểm đặt lại. Tôn trọng `Retry-After` nếu có. Nếu `x-should-retry: false`, dừng thử lại, kể cả khi [cả nhóm hết hạn mức](/vi/features/smart-routing/) và không có `Retry-After`. |
| 503 kèm `Retry-After: 1` khi tải lên | Nếu dùng máy chủ độc lập trên `master` sau 1.1.2, kiểm tra [giới hạn tổng dung lượng đang xử lý](/vi/deployment/cloud/) và số lượt tải đồng thời trước khi kết luận tài khoản hết hạn mức. |
| `usage_acceptance_failed` | Gateway không ghi nhận được mức sử dụng. Kiểm tra dung lượng và lỗi SQLite; đừng chuyển tài khoản hay gửi lại tác vụ có thể đã tính phí. |
| HTTP 200 nhưng luồng bị cắt | Kiểm tra sự kiện kết thúc hoặc lỗi trong luồng và bộ đệm SSE của proxy. Không thực thi lệnh gọi công cụ có đối số chưa đầy đủ. Với ảnh hoặc video, tra mã tác vụ nếu đã nhận được. |

## Tra một yêu cầu trên `master` sau 1.1.2

1. Trong **Console log**, nhập chính xác `x-request-id` hoặc chọn mã đó để mở **Usage → Request details**. Dùng mã của gateway, không dùng **Upstream request ID**. Xem lần thử, đường đi qua combo, trạng thái HTTP và thời gian. Dùng **Account ID** để lọc theo tài khoản đã xử lý, không phải khóa của ứng dụng khách. **Status** lọc theo trạng thái đã ghi, chẳng hạn `error`.
2. Nếu không thấy gì, xóa các bộ lọc khác, kể cả **Only non-zero usage**. Kiểm tra **Settings → Observability**. Tùy chọn này ghi siêu dữ liệu, không lưu nội dung lời nhắc và không khôi phục các lần gọi đã bỏ qua. `OBSERVABILITY_ENABLED` và `ENABLE_REQUEST_LOGS` có thể ghi đè lựa chọn trên giao diện.
3. Nếu cần tách thời gian chuẩn bị và thời gian chờ tiêu đề nhà cung cấp, đặt `KITSUNE_ROUTER_REQUEST_TIMING=1` trong môi trường máy chủ. Không bật `KITSUNE_ROUTER_ROUTE_HEADERS=1` nếu máy khách không được phép thấy tên tuyến. `KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS=1` bỏ cả tên tiêu đề nhạy cảm khỏi các tệp nhật ký yêu cầu mới, không sửa các tệp đã có.

Nếu luồng bị cắt, `KITSUNE_ROUTER_STREAM_DIAGNOSTICS=1` ghi một bản tóm tắt khi luồng SSE hoặc NDJSON kết thúc, không ghi nội dung sự kiện. Việc gateway đã xếp dữ liệu vào hàng đợi không chứng minh máy khách nhận được sự kiện cuối. Với Chat và Google SSE, `KITSUNE_ROUTER_STREAM_PREFLIGHT_MS` cho phép kiểm tra phần đầu luồng trước khi trả HTTP 200. Mặc định tắt, tối đa 1.000 ms; không cho phép phát lại tác vụ đã tính phí hoặc chưa rõ kết quả.

Nếu bật ghi tệp mà không thấy tệp mới trong `DATA_DIR/logs`, kiểm tra `KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES`. Giới hạn này áp dụng theo tiến trình và tính cả tệp đã có. Để trống nếu không đặt giới hạn. Nếu đặt `0` hoặc nhập giá trị không hợp lệ, gateway ngừng ghi tệp mới. Gateway không tự xóa tệp cũ; sau khi dọn dẹp theo chính sách lưu trữ, khởi động lại dịch vụ.

Chỉ gửi [báo cáo lỗi](https://github.com/ByKitsune/kitsune-router/issues) với ví dụ tối thiểu đã ẩn dữ liệu. Không đính kèm lời nhắc thật, mã nguồn riêng, URL OAuth, cookie, khóa, `.env`, bản sao lưu hoặc chứng chỉ riêng. [Hướng dẫn vận hành](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md).
