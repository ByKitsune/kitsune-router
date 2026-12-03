# Kitsune Router

**Your models. Your routes.**

Gateway AI ưu tiên cục bộ, trung lập giữa các nhà cung cấp, do [ByKitsune](https://bykitsune.com) duy trì và tài trợ. Bạn chọn mô hình, tài khoản và thứ tự dự phòng. Không bắt buộc tài khoản ByKitsune hay mua API lưu trữ sẵn. Yêu cầu vẫn được gửi tới upstream đã cấu hình; local-first không có nghĩa là suy luận ngoại tuyến.

[English](../README.md) · [Kho mã](https://github.com/ByKitsune/kitsune-router) · [Thay đổi](../CHANGELOG.md) · [Di chuyển](../docs/MIGRATION.md)

## Nhà cung cấp ByKitsune chính thức

ByKitsune được làm nổi bật là nhà cung cấp chính thức ở đầu danh sách. Trong **Providers**, chọn **Connect ByKitsune**, thêm khóa từ [trang khóa ByKitsune](https://bykitsune.com/dashboard?tab=keys), rồi chọn **Fetch Models**. API dùng `https://api.bykitsune.com/v1` với xác thực Bearer; dùng các route `bykitsune/<model-id>` được trả về. Bạn vẫn chọn tài khoản và thứ tự định tuyến.

Tích hợp này thuộc mã nguồn hiện tại.

## Phát hành và cài đặt

**Kitsune Router 1.1.0**. Trước khi cài, hãy kiểm tra thẻ phát hành, phiên bản gói npm và thẻ ảnh container. [GitHub Release v1.1.0](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.0) · [@bykitsune/router@1.1.0](https://www.npmjs.com/package/@bykitsune/router/v/1.1.0) · [ghcr.io/bykitsune/kitsune-router:1.1.0](https://github.com/orgs/ByKitsune/packages/container/package/kitsune-router)

### Lịch sử phát hành tháng 11 năm 2026

**1.0.8 đã xuất bản trên npm, GitHub Release và GHCR chính thức.** [Bản ghi phát hành](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) lưu kết quả đọc xác minh và giới hạn của từng kênh. Truy cập GHCR ẩn danh được kiểm tra riêng: yêu cầu cấp quyền ẩn danh quan sát được trả HTTP 401; chỉ kết quả này không xác định tính công khai của gói.

Xác minh mã nguồn và khả năng sử dụng một bản phân phối là hai kết quả riêng. Kiểm tra từng kênh trong hồ sơ phía trên trước khi cài.

**Lịch sử 1.0.7:** npm, GHCR và GitHub Release đã xuất bản từ `b7f77d07`; các lần cài SQLite và khay hệ thống tuần tự bằng `--no-save` có thể xóa phụ thuộc của nhau. Mã nguồn 1.0.8 sửa việc giữ các pin này. [Bản ghi phát hành](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) giữ lại vấn đề đã quan sát và trạng thái của từng bản phân phối.

**Lịch sử phân phối 1.0.2 (kết quả đọc xác minh tại thời điểm đó):**

**Container 1.0.2 đã xuất bản private; pull ẩn danh còn chờ; npm bị chặn.** Nguồn bất biến `65c8b97d`: 9.041 qua, 100 skip, không lỗi. Recovery `40485038668` xuất bản GHCR `1.0.2`/`latest`; readback xác thực digest/provenance/SPDX và smoke độc lập image đã xuất bản đều qua. Gói vẫn **private** ở lần đọc cuối: chủ chọn Public nhưng chưa xác nhận xong, grant ẩn danh HTTP 401. npm vẫn E403/readback công khai HTTP 404, thay token chưa xác nhận. Chỉ dùng lệnh npm sau xuất bản npm được xác minh; hiện dùng nguồn hoặc quyền truy cập container private được phép. Không GitHub Release hay triển khai production. [Bằng chứng 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md) · [Docker](../DOCKER.md).

Không di chuyển tag: `v1.0.1` tại `74583402` qua SSH/CI, nhưng gate GHCR lỗi trước login/push nên không có image chính thức. Lệnh npm publish lỗi, chưa rõ nguyên nhân; readback công khai HTTP 404 ngày 2026-10-27, không tạo GitHub Release. `v1.0.0` tại `390a6567` không xuất bản npm/GHCR sau lỗi test di chuyển. [Lần thử 1.0.1](../releases/RELEASE_NOTES_v1.0.1.md) · [Ứng viên 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md). Đồng hồ test và chẩn đoán npm không thay đổi thứ tự hay chính sách ownership fail-closed production. Không dùng số test cũ xác minh 1.0.2; giữ nguồn gốc 0.x.

### Cài đặt

Yêu cầu **Node.js >=22.19.0**. Chỉ dùng sau khi phát hành:

```bash
npm install -g @bykitsune/router@1.1.0
kitsune-router
# Hoặc: npx @bykitsune/router@1.1.0
```

Chạy từ kho chính thức đã xác nhận hoặc checkout hiện có, ở gốc không có thư mục con `app/`:

Chỉ với bản cài **mới**, tạo secret một lần trong `kitsune-router.source.env` riêng (shell POSIX/Bun). `next dev` không chạy bộ sinh secret của launcher; thiếu `JWT_SECRET` ngẫu nhiên tối thiểu 32 ký tự thì đăng nhập lỗi. Khi di chuyển giữ giá trị hiệu lực `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` và `DATA_DIR` tuyệt đối. Xem lại file, thay giá trị ví dụ chỉ cho cài mới; không công khai/commit `kitsune-router.source.env`.

Dùng Bun để phát triển và chạy production từ mã nguồn. [Cài từ mã nguồn với Bun](../docs/INSTALLATION.md#source-checkout)

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Keep runtime secrets outside the checkout and standalone build.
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

Đặt `INITIAL_PASSWORD` mạnh trước khi mở truy cập. Vào `http://localhost:20128/dashboard`, kết nối nhà cung cấp được phép, tạo/sao chép khóa gateway. Base URL: `http://localhost:20128/v1`. Chọn mô hình thực sự có trong danh mục; `/api/health` không chứng minh quyền truy cập upstream.

## Tích hợp

Lệnh là **`kitsune-router`**, khóa nhà cung cấp là **`kitsunerouter`**. Codex dùng `~/.codex/config.toml`:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Tạo combo ví dụ `my-route` trước. Biến môi trường chứa khóa gateway đã cấp, không tự tạo khóa. Claude Code dùng `ANTHROPIC_BASE_URL=http://localhost:20128` và tự thêm `/v1/messages`. Xem lại preset, giữ nguyên thiết lập khác. [Ví dụ đầy đủ](../docs/INTEGRATIONS.md).

## Di chuyển và an toàn

Dừng gateway cũ cùng helper, sao lưu **toàn bộ** thư mục riêng tư. Khởi động có thể chuyển `~/.zenrouter` hoặc `~/.9router` sang `~/.kitsune-router` (tương ứng dưới `%APPDATA%` trên Windows), kiểm tra snapshot SQLite nhất quán và file đã sao chép. Giữ bản gốc, không ghi đè đích đã tồn tại. `DATA_DIR` được đặt rõ ràng luôn ưu tiên và không bị di chuyển.

Giữ `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/`, `mitm/`. Không đổi salt mã hóa hoặc chứng chỉ gốc đã tin cậy chỉ để đổi tên. Không đảm bảo mọi khóa nhà cung cấp đều mã hóa khi lưu. Biến mới: `KITSUNE_ROUTER_*`; header: `x-kitsune-router-*`; provider: `kitsunerouter`. `/v1/*` và cổng 20128 không đổi; không bắt buộc alias lệnh/provider cũ.

Docker giữ volume/mount ở `DATA_DIR` hiệu lực: mặc định `/app/data` hoặc path tuyệt đối tùy chỉnh hỗ trợ; chỉ linux/amd64. Linux hạn chế cần dừng/backup rồi dùng `DATA_DIR` rõ ràng giữ nguồn không di chuyển hoặc nhờ review đặc quyền; không bỏ qua permission. Kiểm tra image, mirror tùy chọn. [Cài đặt](../docs/INSTALLATION.md) · [Docker](../DOCKER.md) · [Vận hành](../docs/OPERATIONS.md).

Tiết kiệm nén tùy khối lượng công việc; không cam kết tỷ lệ cố định, hạn mức vô tận hay hoạt động liên tục. Chi phí ước tính không phải hóa đơn; chưa rõ không có nghĩa miễn phí. Quyền tài khoản, khu vực và điều khoản upstream vẫn áp dụng. Không có dịch vụ Kitsune hosted mặc định; đồng bộ đám mây cũ đã bị gỡ. Gate nguồn/hiện vật local không chứng minh xuất bản registry. [Bằng chứng 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md).

## Ghi nhận và giấy phép

Cảm ơn tác giả/cộng tác viên ZenRouter/9Router, gồm Joy, cùng [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), [Ponytail](https://github.com/DietrichGebert/ponytail). Giữ nguyên thông báo bản quyền và nguồn gốc lịch sử. MIT: [LICENSE](../LICENSE).
