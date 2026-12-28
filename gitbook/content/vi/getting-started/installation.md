# Cài đặt

Dùng `bun --version` để kiểm tra **Bun 1.4.4 trở lên**. Cả [bản phát hành 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) và mã nguồn JavaScript đều chạy bằng Bun. [npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) là nơi phân phối gói; không còn hỗ trợ cài hoặc chạy gateway bằng Node.js/npm. CI và ảnh dựng từ mã nguồn dùng Bun 1.4.5.

## Nếu đã có dữ liệu

1. Dừng gateway, khay hệ thống, các tiến trình phụ trợ và mọi tiến trình ghi SQLite. Sao lưu **toàn bộ** thư mục dữ liệu và các biến môi trường riêng của dịch vụ. Giữ `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/`, `mitm/` và mọi tệp khóa cũ. Không sao chép riêng tệp SQLite đang mở.
2. Giữ nguyên đường dẫn tuyệt đối `DATA_DIR`, volume và các giá trị `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` đang có hiệu lực. Không chạy đoạn tạo khóa cho cài mới. Khi không đặt `DATA_DIR`, lần khởi động đầu có thể sao chép trạng thái đã dừng từ `~/.zenrouter` hoặc `~/.9router` sang `~/.kitsune-router` mà vẫn giữ bản gốc. Không tự hợp nhất hai thư mục.
3. Chừa dung lượng cho bản sao SQLite được xác minh trước khi nâng cấp. Bản 1.1.2 dùng **schema 8**: lịch sử sử dụng lưu ID và nhãn khóa đã che. Cấu hình và bản sao lưu vẫn có thể chứa thông tin xác thực. Mã nguồn ngày 28 tháng 12 sau 1.1.2 giữ nguyên schema 8 và sổ theo dõi di chuyển ở mức 5, không yêu cầu chuyển đổi lại.
4. Khởi động một bản duy nhất rồi kiểm tra tài khoản, combo, mức sử dụng theo khóa và `/api/health`. Nếu chuyển đổi thất bại, giữ cả bản gốc và bản sao; làm theo [hướng dẫn khôi phục](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) thay vì xóa khóa bảo vệ hay chỉnh số phiên bản trong SQLite.

## Trình khởi chạy 1.1.2

Khi cài mới, đặt `INITIAL_PASSWORD` mạnh trong môi trường riêng **trước khi khởi động**. Dùng `--host 127.0.0.1` để chỉ nhận kết nối từ máy này; nếu bỏ tùy chọn đó, chương trình có thể lắng nghe trên mọi giao diện mạng.

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

Hoặc cài toàn cục. Bun chỉ chạy các script vòng đời của gói được tin cậy. Đọc `postinstall` trước khi cho phép chạy: script chuẩn bị dữ liệu riêng và gói khay hệ thống.

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` kiểm tra các tệp máy chủ mà không khởi động dịch vụ. Sau khi chạy lệnh cuối, mở cửa sổ lệnh khác và dùng `curl -fsS http://127.0.0.1:20128/api/health` để kiểm tra máy chủ đang chạy. Cả hai cách đều không thử tài khoản nhà cung cấp. Xem danh sách gói bằng `bun pm -g ls`; gỡ bằng `bun remove -g @bykitsune/router`. Gỡ gói không xóa dữ liệu.

## Từ mã nguồn

Chọn nhánh `master` và ghi lại mã commit nếu cần các [sửa đổi sau 1.1.2](/vi/changelog/). Chỉ nhìn số phiên bản không phân biệt được mã nguồn này với gói đã phát hành.

Trên mã nguồn này, nếu bạn thay gói trình khởi chạy trong khi máy chủ vẫn chạy, bảng điều khiển có thể hiển thị hai phiên bản khác nhau: gói đã cài và máy chủ đang chạy. Muốn tắt tra cứu phiên bản mới ở cả trình khởi chạy và bảng điều khiển, đặt `KITSUNE_ROUTER_DISABLE_UPDATE_CHECK=1`. Bạn vẫn xem được phiên bản cục bộ. Container không dùng thông báo cập nhật gói npm.

**Đoạn dưới chỉ dành cho cài mới**, dùng shell POSIX và Bun. Máy chủ phát triển không dùng bộ tạo khóa của trình khởi chạy. Muốn đăng nhập bảng điều khiển, cần `JWT_SECRET` ngẫu nhiên dài ít nhất 32 ký tự. Tạo một lần và giữ tệp `kitsune-router.source.env` ngoài thư mục mã nguồn. Nếu tệp đã có, kiểm tra riêng xem nó có thuộc bản cài này không; ví dụ không ghi đè tệp.

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Giữ tệp bí mật ngoài thư mục mã nguồn và bản dựng.
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // Preserve an existing installation.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

`bun install --frozen-lockfile` dùng `bun.lock` của kho. Ví dụ trên chỉ định `$PWD/.data` bằng đường dẫn tuyệt đối. Nếu không chỉ định, mặc định là `~/.kitsune-router` hoặc `%APPDATA%\kitsune-router` trên Windows. Gateway chỉ dùng `bun:sqlite` cho dữ liệu và lịch sử sử dụng.

Để chạy bản dựng độc lập, dừng máy chủ phát triển. Từ gốc kho, dùng lại biến `kitsune_env` trỏ đến tệp riêng đã chuẩn bị. Không để `.env` chứa bí mật trong thư mục dựng hoặc dùng cơ sở dữ liệu đang phục vụ để dựng ứng dụng.

```bash
bun run build
HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js
```

Máy chủ độc lập đổi thư mục làm việc và đọc `HOSTNAME`/`PORT` từ môi trường chứ không dùng cờ của trình khởi chạy. `DATA_DIR` tương đối có thể mở nhầm cơ sở dữ liệu trống. [Chi tiết cài từ mã nguồn](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INSTALLATION.md#source-checkout) · [Container và kiểm tra digest](/vi/deployment/cloud/) · [Bắt đầu](/vi/getting-started/quick-start/).
