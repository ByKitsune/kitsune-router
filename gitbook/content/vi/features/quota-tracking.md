# Quota và usage

**Usage** cho biết những lần gọi đã ghi nhận. **Quota Tracker** hiển thị hạn mức và thời điểm đặt lại nếu nhà cung cấp báo về. Hóa đơn hoặc số dư của nhà cung cấp mới cho biết số tiền thực tế.

## Hiểu dữ liệu

- **Endpoint → API Keys → Show usage** hiển thị hôm nay, 30 ngày và toàn bộ lịch sử còn lưu theo khóa. Dùng **Key ID** khi lọc, không dán khóa bí mật hay nhãn đã che. Đổi khóa mà giữ cùng ID không làm mất lịch sử cũ.
- Trên `master` sau 1.1.2, nếu nhà cung cấp chỉ báo tổng token, các phần đầu vào và đầu ra chưa biết vẫn để trống. Không cộng lại phần bộ nhớ đệm hoặc suy luận đã nằm trong tổng. **Giá chưa biết không phải miễn phí**: `costCoverage` chỉ phản ánh phần đã định giá. `null` khác 0.
- [Mức tốc độ thực nhận](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md) có thể khác mức yêu cầu. Một lần thử bị hủy vẫn có thể phát sinh phí. Giới hạn token không đặt trần chi phí.

## Dành lại một phần hạn mức

Trong **Providers → Codex** hoặc **Claude Code**, sửa kết nối và mở **Account usage limits**. Đặt phần trăm đã dùng tối đa cho cửa sổ 5 giờ hoặc hằng tuần. Để trống nếu không muốn đặt giới hạn. Ví dụ, nhập `50` cho cửa sổ 5 giờ để bỏ qua tài khoản sau khi số liệu mới cho thấy đã dùng ít nhất một nửa hạn mức.

Nếu không xác minh được cửa sổ đã đặt giới hạn, gateway cũng bỏ qua tài khoản đó. Những yêu cầu đang chạy và báo cáo đến chậm vẫn có thể làm mức sử dụng vượt ngưỡng. **Hide connection** chỉ ẩn hàng trong trình duyệt này; dùng **Hidden connections** để hiện lại. Muốn ngừng chọn tài khoản, hãy tắt kết nối hoặc [tạm dừng định tuyến](/vi/features/smart-routing/) nếu bản cài hỗ trợ.

**Dùng tín dụng đặt lại hạn mức Codex là thao tác không thể hoàn tác.** Chỉ xác nhận khi đã kiểm tra đúng tài khoản. Gateway chọn tín dụng hợp lệ hết hạn sớm nhất. Nếu mất kết nối khi xác nhận, kiểm tra danh sách tín dụng và hạn mức tại nhà cung cấp trước khi quyết định có thử lại hay không.

## Làm mới dashboard

Kể từ thay đổi ngày 29-10-2026, khi có dữ liệu vừa ghi hoặc khi kết nối lại, bảng điều khiển tải lại thống kê và biểu đồ của kỳ đang chọn. Hoạt động trực tiếp không thay thế tổng theo kỳ. `24h` là 24 giờ gần nhất; `today` tính từ nửa đêm theo giờ máy chủ.

Nếu tải lại thất bại, giao diện giữ lần tải thành công gần nhất và nhãn thời gian tương ứng. Kiểm tra nhãn, chọn thử lại hoặc đăng nhập lại khi được yêu cầu. Tải lại các tab đã mở trước khi nâng cấp. Chưa xác nhận nguyên nhân sự cố ban đầu trên hệ thống đang chạy.

## Phạm vi giá

Đơn giá token văn bản từ models.dev chỉ áp dụng khi khớp sản phẩm, nhà cung cấp và ID mô hình. Gateway thử đồng bộ sáu giờ một lần. Một lần ghi nhận giá có hiệu lực trong 24 giờ kể từ lúc quan sát; lỗi tải và HTTP 304 không gia hạn thời gian đó. `MODEL_CATALOG_SYNC=off` tắt đồng bộ qua mạng, không xóa giá đã lưu. [Đối chiếu ngày 12-12](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-12-modelsdev-refresh.md) · [Danh mục ngày 22-12-2026](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-model-pricing.md).

Việc tự bổ sung giá còn thiếu chỉ dùng đơn giá hợp lệ tại thời điểm yêu cầu. Nâng cấp không tự thay các khoản đã ghi bằng giá hôm nay. Muốn dùng giá hiện tại cho lịch sử còn lưu:

1. Chọn kỳ trong **Usage → Update usage estimates**. Chọn **Fill missing prices only** nếu chỉ cần bổ sung giá chưa biết.
2. Chỉ chọn **Include Codex and Claude Code API equivalents in this update** nếu muốn so sánh với giá API công khai. Ghi số so sánh cho yêu cầu mới là tùy chọn riêng, mặc định tắt.
3. Chọn **Preview changes** và kiểm tra số bản ghi, tổng phụ và lý do bỏ qua trước khi xác nhận. Làm mới ước tính cũ có thể tăng hoặc giảm tổng hiển thị. Nếu bị gián đoạn, xem trước lại vì một số lô có thể đã được ghi.

Số USD quy đổi không phải hóa đơn thuê bao. Tín dụng Codex mua thêm được hiển thị riêng; đối chiếu hạn mức Go và số dư OpenCode trên trang nhà cung cấp. [Quy tắc cập nhật lịch sử](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-price-history.md).

## Lưu trữ và giám sát

Cấu hình và lịch sử dùng chung `${DATA_DIR}/db/data.sqlite`; `usage.json` và `db.json` chỉ là nguồn nhập cũ. Dừng mọi tiến trình ghi rồi [sao lưu toàn bộ thư mục riêng](/vi/getting-started/installation/). Kiểm tra xác thực và tên chỉ số tại `/api/metrics` của bản cài trước khi đặt cảnh báo; không dùng `rate()` hoặc `increase()` cho số liệu của cửa sổ trượt. [Hướng dẫn vận hành](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md).
