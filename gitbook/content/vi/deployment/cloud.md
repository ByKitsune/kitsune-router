# VPS và container

Bạn tự vận hành máy chủ. Đường hầm chỉ cho phép truy cập gateway đang chạy, không đồng bộ dữ liệu, khóa hay tài khoản sang máy khác. `localhost` luôn trỏ đến máy gửi yêu cầu. Không cần tài khoản ByKitsune.

## Dịch vụ nguồn

Dùng Bun 1.4.4 trở lên và `bun install --frozen-lockfile` tại gốc kho. [Dựng máy chủ độc lập](/vi/getting-started/installation/) rồi cấp `DATA_DIR` tuyệt đối, bí mật cài đặt và mật khẩu qua môi trường riêng của dịch vụ. Không đưa khóa vào ảnh hoặc tệp cấu hình công khai. Nếu cần các sửa đổi trên `master` sau 1.1.2, ghi lại commit đã dựng; nâng cấp gói không tự thay container đang chạy.

Nếu nhiều tài khoản OAuth cùng sắp hết hạn, trên `master` sau 1.1.2 bạn có thể đặt `KITSUNE_ROUTER_BACKGROUND_REFRESH_MAX_PER_MINUTE` để giới hạn số lượt làm mới theo lịch trong mỗi tiến trình và `KITSUNE_ROUTER_BACKGROUND_REFRESH_JITTER_SECONDS` để phân tán thời điểm bắt đầu. Các biến này không kéo dài hiệu lực token hay giới hạn việc làm mới trong lúc xử lý yêu cầu.

## Container

[GitHub Release 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) không xác nhận rằng ảnh cùng phiên bản đã có trên GHCR hoặc có thể tải ẩn danh. Dùng quyền truy cập registry của bạn để kiểm tra thẻ, digest và nền tảng:

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.2
```

Nếu không đọc được manifest hoặc không thấy `linux/amd64`, dừng lại và kiểm tra quyền, thẻ và kiến trúc. Không thay bằng `latest` theo phỏng đoán. Khi đã xác minh, đặt `KITSUNE_ROUTER_IMAGE` cho ví dụ Compose dưới đây thành tham chiếu đầy đủ `ghcr.io/bykitsune/kitsune-router@sha256:…` với digest thật. Cấp `INITIAL_PASSWORD` mạnh qua môi trường riêng.

```yaml
services:
  kitsune-router:
    image: "${KITSUNE_ROUTER_IMAGE:?Set a verified image digest}"
    platform: linux/amd64
    stop_grace_period: 20s
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set a strong dashboard password}
```

Ví dụ mới lưu dữ liệu ở `./data` trên máy chủ. Khi nâng cấp, giữ nguyên volume cũ và gắn vào đúng `DATA_DIR` bên trong container, mặc định `/app/data`. Đổi tên volume có thể tạo thư mục trống. Dừng mọi tiến trình ghi trước khi sao lưu toàn bộ thư mục, kể cả `secrets.json`, `secrets.env` nếu có, `machine-id`, `auth/` và `mitm/`. Không chia sẻ SQLite qua NFS/SMB giữa các máy. [Hướng dẫn Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md) · [Khôi phục](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).

## Ranh giới tin cậy

- Dùng HTTPS có xác thực và tường lửa. Chỉ mở các tuyến API cần thiết. Bảo vệ riêng bảng điều khiển và API quản trị; cookie phiên quản trị không phải khóa gọi `/v1`. Không công khai Headroom hoặc giao diện điều khiển MITM.
- Đặt giới hạn thời gian và dung lượng tải lên, tắt bộ đệm của proxy cho SSE. Proxy ngược tin cậy trên loopback phải thêm địa chỉ thực của bên kết nối vào cuối `X-Forwarded-For`, không chuyển nguyên giá trị do máy khách cung cấp.
- Với máy chủ độc lập trên `master` sau 1.1.2, `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` giới hạn tổng dung lượng các yêu cầu đang xử lý trong mỗi tiến trình. Gateway tính cả phần dự phòng để giải nén và giữ phần đã tính đến khi phản hồi kết thúc. Để trống hoặc đặt `0` để tắt. Khi vượt ngưỡng, gateway trả 503 kèm `Retry-After: 1`. Đây không phải giới hạn bộ nhớ của container.
- Trên `master` sau 1.1.2, `KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS` áp dụng giữa hai yêu cầu. `KITSUNE_ROUTER_STREAM_HEADERS_TIMEOUT_MS` và `KITSUNE_ROUTER_MINIMAX_CODE_HEADERS_TIMEOUT_MS` giới hạn thời gian chờ tiêu đề trả về, không phải thời lượng câu trả lời đang truyền. `KITSUNE_ROUTER_MAX_CONNECTING_PER_ORIGIN` giới hạn số kết nối đang mở đồng thời tới cùng một nguồn, không phải tổng số phiên đang hoạt động. Xem [biến môi trường](https://github.com/ByKitsune/kitsune-router/blob/master/.env.example).

## Relay cho nhà cung cấp

Relay chuyển lưu lượng từ gateway tới nhà cung cấp, không thay thế địa chỉ HTTPS cho máy khách. Trong **Proxy pools → Deploy Relay**, chọn Cloudflare, Deno hoặc Vercel. Chỉ triển khai ở nơi bạn cho phép xử lý nội dung và thông tin xác thực.

Để trống **Additional HTTPS origins** để dùng danh mục tích hợp. Với điểm cuối riêng hoặc theo khu vực, có thể thêm tối đa 32 nguồn HTTPS chính xác. **Custom origins only** giới hạn relay trong danh sách của bạn; nhớ thêm cả máy chủ làm mới token, đọc hạn mức và danh mục nếu khác máy chủ suy luận.

**Test proxy** chỉ kiểm tra chặng gateway–relay. Kiểm tra riêng kết nối nhà cung cấp trước khi chuyển lưu lượng. Nếu relay cũ dùng danh sách tĩnh, hãy triển khai relay mới, kiểm tra và gán lại từng kết nối. Khi gặp 403, phân biệt lỗi xác thực relay, đích không được phép và từ chối từ nhà cung cấp; không đổi proxy để né chính sách. [Cấu hình relay](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#network-workspace-and-managed-relays).
