# Kitsune Router

**Your models. Your routes.**

Kitsune Router là gateway AI chạy ngay trên máy của bạn, do [ByKitsune](https://bykitsune.com) duy trì và tài trợ. Bạn có thể kết nối trình soạn thảo và các công cụ dòng lệnh với cùng một gateway, tự chọn mô hình, tài khoản và thứ tự dự phòng. Gateway không ưu tiên nhà cung cấp nào và không yêu cầu bạn tạo tài khoản ByKitsune hay mua dịch vụ API do bên khác vận hành.

Chạy gateway trên máy không có nghĩa là mô hình suy luận ngoại tuyến. Nội dung yêu cầu, kết quả gọi công cụ và tệp đính kèm có thể được gửi tới nhà cung cấp đã chọn. Đăng nhập được vào tài khoản thuê bao không đồng nghĩa với việc bạn được phép chuyển tiếp yêu cầu qua gateway.

[English](../README.md) · [Kho mã](https://github.com/ByKitsune/kitsune-router) · [Thay đổi](../CHANGELOG.md) · [Di chuyển](../docs/MIGRATION.md)

## Phát hành và cài đặt

**Kitsune Router 1.1.2** đã có trên [GitHub](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) và [kho gói npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2). Dùng **Bun 1.4.4 trở lên** để cài và chạy. Kiểm tra bằng `bun --version`. Không còn hỗ trợ cài bằng Node.js hoặc npm.

[Báo cáo đối chiếu ngày 28/12](../docs/audit/2026-12-28-upstream-reconciliation.md) mô tả các thay đổi trên nhánh JavaScript `master` sau khi phát hành 1.1.2. Mã nguồn vẫn hiển thị `1.1.2`, nhưng gói đã phát hành không chứa những thay đổi này. Đây không phải là bản phát hành hay đợt triển khai mới. Muốn dùng các thay đổi này, hãy chạy từ mã nguồn và ghi lại mã commit.

**Nếu đã có dữ liệu**, trước khi cài hãy dừng gateway, các tiến trình phụ trợ và mọi ứng dụng đang ghi vào SQLite. Sao lưu riêng **toàn bộ** `DATA_DIR` cùng tệp chứa khóa bí mật bên ngoài. Làm theo [hướng dẫn nâng cấp](../docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation), không tạo lại khóa như khi cài mới.

### Cài đặt

Để chạy bản phát hành ngay trên máy, không cần cài toàn cục:

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

Hoặc cài toàn cục như dưới đây. Bun chỉ chạy tập lệnh cài đặt của các gói đáng tin cậy. Trước khi cấp quyền, hãy xem `postinstall` vì tập lệnh này chuẩn bị dữ liệu riêng tư và gói hỗ trợ khay hệ thống.

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` kiểm tra gói máy chủ mà không khởi động gateway. Nếu bỏ `--host 127.0.0.1`, CLI có thể nhận kết nối từ bên ngoài máy.

### Cài mới từ mã nguồn

Ví dụ này dùng shell POSIX để chạy máy chủ phát triển. Chọn thư mục cha chưa có tệp `kitsune-router.source.env`. Khác với CLI, `next dev` không tự tạo khóa. Để đăng nhập bảng điều khiển, bạn cần `JWT_SECRET` ngẫu nhiên dài ít nhất 32 ký tự. Tạo tệp một lần bên ngoài kho mã, giữ kín và dùng lại khi khởi động. Không đưa tệp vào Git.

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# Giữ thông tin bí mật bên ngoài kho mã và bản dựng.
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
  if (error.code !== "EEXIST") throw error; // Không ghi đè tệp có sẵn.
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

Khi [triển khai từ mã nguồn](../docs/INSTALLATION.md#source-checkout), chạy `bun run build` mà không đưa tệp bí mật vào bản dựng. Khởi động bằng `HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js`. Dùng đường dẫn tuyệt đối cho `DATA_DIR` vì máy chủ đổi thư mục làm việc.

## Tích hợp

1. Đặt `INITIAL_PASSWORD` mạnh trước khi mở quyền truy cập. Vào `http://localhost:20128/dashboard` và chọn **Providers** để kết nối tài khoản mà bạn có quyền dùng.
2. **Google có thể tạm ngưng hoặc khóa vĩnh viễn tài khoản** nếu bạn dùng OAuth của Gemini CLI hay Antigravity qua gateway bên thứ ba. Cả hai đều tắt mặc định. Người vận hành phải [đặt biến môi trường để xác nhận đã chấp nhận rủi ro](../docs/audit/2026-12-22-js-router.md#google-oauth-risk) rồi khởi động lại gateway. Lựa chọn này áp dụng cho cả tài khoản cũ lẫn mới của từng dịch vụ đã chọn, không thay thế sự cho phép của Google.
3. Trong **Endpoint → API Keys**, tạo hoặc sao chép **khóa API của gateway** vào biến `KITSUNE_ROUTER_API_KEY` trên máy khách. Không đưa khóa của nhà cung cấp hoặc token OAuth cho máy khách. Việc đặt biến môi trường không tự tạo khóa.
4. Đặt URL cơ sở là `http://localhost:20128/v1`. Gửi `GET /v1/models` kèm khóa gateway dưới dạng Bearer rồi chọn đúng ID mô hình hoặc combo đã tạo. `/api/health` không xác nhận quyền dùng mô hình. Chạy thử mô hình có thể phát sinh phí.

Tên lệnh là **`kitsune-router`**, còn mã nhà cung cấp trong cấu hình máy khách là **`kitsunerouter`**. Ví dụ cho `~/.codex/config.toml` của Codex:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

`my-route` không phải mô hình có sẵn. Tạo combo đó trước hoặc thay bằng ID mô hình đang hoạt động. Với Claude Code, đặt `ANTHROPIC_BASE_URL=http://localhost:20128` và dùng khóa gateway cho `ANTHROPIC_AUTH_TOKEN`. Claude Code tự thêm `/v1/messages`. Xem lại thay đổi để giữ nguyên các thiết lập khác. [Ví dụ tích hợp](../docs/INTEGRATIONS.md)

## Nhà cung cấp ByKitsune chính thức

Trong mã nguồn hiện tại, ByKitsune được đánh dấu là nhà cung cấp chính thức ở đầu danh sách. Vị trí này không quyết định thứ tự định tuyến. Nếu muốn dùng, chọn **Providers → Connect ByKitsune**, thêm khóa từ [trang quản lý khóa ByKitsune](https://bykitsune.com/dashboard?tab=keys), rồi chọn **Fetch Models**. Gateway dùng xác thực Bearer với `https://api.bykitsune.com/v1`. Trên máy khách, chọn tuyến `bykitsune/<model-id>` từ danh mục vừa tải.

## Các thay đổi trên `master` sau 1.1.2

- **Cấu hình đúng máy:** **CLI tools** sửa tệp trên máy chạy gateway, không phải máy đang mở bảng điều khiển. Hãy sao lưu trước, kiểm tra URL rồi chọn khóa do chính gateway đó cấp. Nếu công cụ chạy trên máy khác, hãy cấu hình thủ công ở máy đó. Tên biến trong bản xem trước không phải là khóa.
- **Chọn mô hình cho từng công cụ:** trong Pi, dùng **Add all active models** để thêm hàng loạt rồi chỉnh kiểu đầu vào, mức suy luận và giới hạn token cho từng mô hình. Với Hermes, thay đổi chỉ áp dụng cho hồ sơ đã chọn. Với jcode, mô hình chọn đầu tiên là mặc định.
- **Giữ tên mô hình trong trình soạn thảo:** nếu máy khách gửi ID không có tiền tố nhà cung cấp, mở **Combos & adapters → Use client model names** và chọn bộ thiết lập sẵn cho Cursor hoặc Claude Code. Kiểm tra từng tên và tuyến đích rồi chọn các combo cần tạo. Thao tác này bỏ qua tên và bí danh đã có, không sửa cấu hình trình soạn thảo.
- **Chọn API cho từng mô hình:** với mô hình chat bạn tự thêm vào một nút tương thích OpenAI, đặt **Upstream API** thành **Chat Completions** hoặc **Responses API**. Với **Match Chat and Responses clients**, gateway giữ nguyên giao thức của yêu cầu Chat và Responses; các định dạng khác dùng giao thức mặc định của nút. Chọn **Provider default** để bỏ thiết lập riêng. URL và thông tin xác thực của nút không đổi.
- **Tạm ngừng dùng một tài khoản:** trong **Providers → Edit Connection → Pause routing until**, chọn thời điểm trong tương lai theo múi giờ của trình duyệt. Xóa thời điểm để dùng lại sớm hơn. Thao tác này chỉ ảnh hưởng đến việc chọn tài khoản cho yêu cầu mới, không hủy yêu cầu đã gửi hay gỡ giới hạn sử dụng.
- **Tìm nguyên nhân khi luồng trả lời bị ngắt:** nếu đã bật ghi chi tiết từ trước, theo liên kết từ **Console log** sang **Usage → Details**. Tìm chính xác `x-request-id`, kể cả chữ hoa và chữ thường, để xem [từng lần thử và đường đi qua các combo](../docs/OPERATIONS.md#trace-a-failed-request). Mục này ghi siêu dữ liệu, không lưu nội dung câu lệnh.
- **Tránh gửi trùng:** HTTP 200 không đảm bảo luồng đã hoàn tất. Nếu chưa rõ nhà cung cấp đã nhận yêu cầu hay chưa, hoặc nếu đã có đầu ra hay phát sinh phí, gateway không gửi lại qua tài khoản hoặc mô hình khác. Hãy kiểm tra lịch sử bên nhà cung cấp. Khi nhận `x-should-retry: false`, máy khách cũng không được tự động gửi lại. Không đổi tài khoản để thử lại yêu cầu bị từ chối do quyền truy cập hoặc chính sách.
- **Xem mức sử dụng theo khóa:** vào **Usage → Select API key** và chọn `keyId`, không nhập khóa bí mật. Khoảng ngày tùy chọn gồm 1–60 ngày tính cả hai đầu theo múi giờ của gateway, muộn nhất là hôm nay. [Báo cáo theo khóa](../docs/OPERATIONS.md#per-key-usage-reports) chỉ tính những yêu cầu còn lưu, không suy ra số liệu từng khóa từ tổng cũ theo ngày.
- **Giữ định dạng cho một quy trình:** trong [Token Saver](../docs/OPERATIONS.md#token-saver-scope), chọn combo và từng tính năng cần bỏ qua. Quy tắc áp dụng cả với combo lồng nhau và không bật lại tính năng đã tắt.

## Di chuyển và an toàn

Giữ nguyên các giá trị `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` và đường dẫn tuyệt đối `DATA_DIR` đang dùng. Ngoài `db/data.sqlite`, cần sao lưu `secrets.json`, `machine-id`, `auth/` và `mitm/`. Đừng đổi salt mã hóa hay chứng chỉ gốc đã tin cậy chỉ vì ứng dụng đổi tên.

Nếu bạn chỉ định `DATA_DIR`, gateway giữ nguyên vị trí đó. Nếu không, khi khởi động, gateway có thể chuyển dữ liệu từ `~/.zenrouter` hoặc `~/.9router` đã dừng sang `~/.kitsune-router` (trên Windows là các thư mục tương ứng trong `%APPDATA%`). Hệ thống kiểm tra tính nhất quán của bản chụp SQLite và các tệp đã sao chép, giữ bản gốc và không ghi đè đích có sẵn. Nếu Linux hạn chế quyền kiểm tra tiến trình, đừng bỏ qua lỗi. Sau khi dừng và sao lưu, hãy đặt `DATA_DIR` trỏ đến vị trí cũ hoặc nhờ quản trị viên kiểm tra.

Bản 1.1.2 dùng `bun:sqlite` với [lược đồ 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records). Chừa đủ chỗ cho bản chụp trước khi nâng cấp. Khóa máy khách được che trong lịch sử sử dụng, nhưng tệp cấu hình và bản sao lưu cũ vẫn có thể chứa thông tin xác thực đầy đủ. Các bản sửa trên `master` không đổi lược đồ.

Giá mới không tự động thay đổi chi phí đã ghi. Hãy xem trước các thay đổi tại **Usage → Update usage estimates** rồi mới xác nhận. Chi phí ước tính bằng USD theo đơn giá API không phải là hóa đơn thuê bao hay khoản phí thực tế do nhà cung cấp báo về. Với Codex, gateway ước tính riêng mức sử dụng tín dụng mua thêm, không cộng vào tổng USD. Chưa biết giá không có nghĩa là miễn phí.

**Docker:** kiểm tra riêng quyền tải, thẻ và digest của `ghcr.io/bykitsune/kitsune-router` cho `linux/amd64`. Gói npm đã phát hành không có nghĩa là ảnh đã có trên GHCR hay có thể tải ẩn danh. Gắn lại volume cũ vào đúng `DATA_DIR` trước đây (mặc định `/app/data` hoặc đường dẫn tuyệt đối bạn đã chọn). Truy cập từ xa cần HTTPS có xác thực. Không có dịch vụ Kitsune lưu trữ sẵn mặc định và tính năng đồng bộ đám mây cũ đã bị gỡ. [Docker](../DOCKER.md) · [Cài đặt](../docs/INSTALLATION.md) · [Vận hành](../docs/OPERATIONS.md)

Các biến mới dùng tiền tố `KITSUNE_ROUTER_*`, các tiêu đề mở rộng dùng `x-kitsune-router-*`. `/v1/*` và cổng 20128 không đổi. Đừng phụ thuộc vào bí danh lệnh hoặc mã nhà cung cấp cũ. Hiệu quả nén tùy khối lượng công việc. Không có cam kết về tỷ lệ tiết kiệm, hạn mức vô tận hay hoạt động liên tục. Quyền tài khoản, giới hạn khu vực và điều khoản của nhà cung cấp vẫn áp dụng.

## Hồ sơ phân phối

**1.1.1:** [GitHub Release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [Gói npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [Docker 1.1.1](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111) · [Nhật ký thay đổi bằng tiếng Việt](../gitbook/content/vi/changelog.md)

### Lịch sử phát hành tháng 11 năm 2026

- **1.0.8** đã xuất bản trên npm, GitHub Release và GHCR chính thức. [Bản ghi phát hành](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) lưu kết quả xác minh và giới hạn của từng kênh. Yêu cầu cấp quyền tải ẩn danh trên GHCR trả về HTTP 401. Riêng kết quả đó không xác định gói có công khai hay không. Xác minh mã nguồn không chứng minh bản phân phối có thể sử dụng được.
- **1.0.7** đã xuất bản từ `b7f77d07` trên npm, GHCR và GitHub Release. Cài SQLite và khay hệ thống lần lượt bằng `--no-save` có thể xóa các gói phụ thuộc của nhau. Bản 1.0.8 khắc phục việc giữ lại các phiên bản phụ thuộc này.

### Các lần phát hành trước đó

- **1.0.2** (`65c8b97d`): 9.041 kiểm thử đạt, 100 bỏ qua, không có lỗi. Lần khôi phục `40485038668` xuất bản GHCR `1.0.2` và `latest`. Việc xác minh digest, nguồn gốc và SPDX có xác thực cùng phép thử độc lập trên ảnh đã phát hành đều thành công. Ở lần kiểm tra đó, gói vẫn ở chế độ riêng tư. Chủ sở hữu chọn Public nhưng chưa xác nhận hoàn tất. Yêu cầu ẩn danh trả về HTTP 401, npm báo E403, kho công khai trả HTTP 404 và chưa xác nhận thay token. Không có GitHub Release hay triển khai thực tế. [Bằng chứng 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md)
- **[1.0.1](../releases/RELEASE_NOTES_v1.0.1.md)** (`74583402`) qua SSH/CI nhưng kiểm tra GHCR thất bại trước khi đăng nhập và đẩy ảnh. Không có ảnh chính thức. Xuất bản npm thất bại chưa rõ nguyên nhân. Kho công khai trả HTTP 404 ngày 2026-10-27 và không có GitHub Release. **1.0.0** (`390a6567`) không phát hành trên npm hay GHCR sau lỗi kiểm thử di chuyển. Các thẻ không thay đổi. Việc sửa đồng hồ kiểm thử và chẩn đoán npm không thay đổi thứ tự hay cách từ chối khi không xác minh được quyền sở hữu trong môi trường thực tế. Số liệu cũ không xác minh 1.0.2. Nguồn gốc của các bản 0.x được giữ nguyên.

## Ghi nhận và giấy phép

Cảm ơn tác giả/cộng tác viên ZenRouter/9Router, gồm Joy, cùng [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), [Ponytail](https://github.com/DietrichGebert/ponytail). Giữ nguyên thông báo bản quyền và nguồn gốc lịch sử. MIT: [LICENSE](../LICENSE).
