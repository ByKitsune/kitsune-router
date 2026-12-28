# Nhà cung cấp thuê bao và OAuth

OAuth là cách cấp quyền, không phải gói thanh toán. Quyền dùng IDE, gói lập trình và API công khai không thay thế nhau. Kiểm tra điều khoản của đúng sản phẩm, tổ chức và khu vực trước khi kết nối.

## Gemini CLI và Antigravity

**Google có thể đình chỉ hoặc khóa vĩnh viễn tài khoản khi dùng OAuth của Gemini CLI hoặc Antigravity qua phần mềm bên thứ ba.** Điều khoản của Google không cho phép cách dùng này. Gói trả phí không loại bỏ rủi ro. Nên dùng ứng dụng chính thức hoặc một [khóa API Gemini riêng](/vi/providers/cheap/) nếu được phép. Vertex AI cũng có cơ chế xác thực riêng.

Hai cấu hình OAuth mặc định tắt. Nếu người vận hành chủ động chấp nhận rủi ro, họ phải đặt `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` trong **môi trường khởi động máy chủ** rồi khởi động lại. Giá trị là `gemini-cli`, `antigravity` hoặc `antigravity,gemini-cli`. Thiết lập áp dụng cho **tất cả tài khoản đã lưu và tài khoản mới** của từng cấu hình được chọn, kể cả yêu cầu chạy nền. `DATA_DIR/.env` được nhập lại không thể cấp sự chấp thuận này.

Khi đăng nhập, đọc cảnh báo lần nữa. Nếu không chấp thuận, chọn **Cancel**. **Accept risk and sign in** chỉ ghi nhận lựa chọn của bạn, không phải sự cho phép từ Google. [Cảnh báo và nguồn chính sách](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-js-router.md#google-oauth-risk).

Trên `master` sau 1.1.2, đăng nhập thành công chưa chứng minh có quyền dùng Code Assist. Nếu Google báo thiếu quyền Cloud Platform, giấy phép hoặc dự án hợp lệ, hãy kiểm tra đúng tài khoản và tổ chức với quản trị viên. Không đổi danh tính, dự án hay tài khoản để né từ chối. Lỗi thiếu tín dụng không cho phép gateway tự mua thêm hoặc tự chuyển sang tuyến trả phí. [Phạm vi xác thực của Google](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md#google-authorization).

## Kết nối tài khoản được phép

1. Mở **Providers** ở `http://localhost:20128/dashboard`, chọn đúng sản phẩm, chẳng hạn Codex, Claude Code hoặc GitHub Copilot.
2. Làm theo quy trình OAuth hoặc nhập mã thiết bị trên trang chính thức của nhà cung cấp. Kiểm tra tài khoản, tổ chức và quyền trước khi xác nhận. Không gửi mã thiết bị, URL chuyển hướng hay token cho người khác.
3. Chọn mô hình phù hợp với tài khoản. Công cụ kết nối tới Kitsune bằng khóa gateway, không dùng cookie trình duyệt hay token làm mới của nhà cung cấp.

Trên `master` sau 1.1.2, nếu thông tin xác thực hết hiệu lực, đăng nhập lại qua quy trình chính thức khi được phép. Nếu tài khoản bị đình chỉ, tổ chức bị vô hiệu hóa hoặc dịch vụ yêu cầu xác minh, dừng gửi yêu cầu và giải quyết với nhà cung cấp. Đăng nhập lại không xóa hạn chế tài khoản đã được xác nhận. Từ chối một nội dung hoặc một mô hình không tự chứng minh cả tài khoản bị khóa.

Với kết nối OAuth **Claude Code** trên `master` sau 1.1.2, bạn có thể chọn **Account usage limits → Require Claude usage credits to be off**. Khi bật tùy chọn này, gateway chỉ xét tài khoản nếu có số liệu mới xác nhận đã tắt sử dụng vượt gói. Nếu trạng thái đang bật, đã cũ hoặc chưa rõ, gateway bỏ qua tài khoản. Muốn thay đổi cách tính phí, hãy thực hiện tại Claude. Tùy chọn này không cấp quyền dùng qua bên thứ ba và không bảo đảm bạn sẽ không mất phí.

Khi Claude xác nhận đã hết hạn mức chung 5 giờ hoặc hằng tuần, thời gian chờ có thể áp dụng cho nhiều mô hình cùng tài khoản. Một lần từ chối chỉ liên quan đến sử dụng vượt gói của một mô hình không đủ để kết luận mọi mô hình đã hết hạn mức.

[Hạn mức và giá so sánh](/vi/features/quota-tracking/) không thay thế hóa đơn; tốc độ cao hoặc sử dụng vượt gói có thể tốn thêm. Không bắt buộc tài khoản ByKitsune hay thứ tự định tuyến. Bảo vệ cả thư mục dữ liệu khi [di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md); không phải mọi thông tin xác thực đều được bảo đảm mã hóa khi lưu. [Dịch vụ miễn phí hoặc cục bộ](/vi/providers/free/).
