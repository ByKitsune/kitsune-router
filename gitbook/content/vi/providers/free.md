# Hạn mức miễn phí và tùy chọn local

Một số upstream có hạn mức miễn phí, dùng thử, endpoint không auth hoặc dịch vụ local tương thích. Không có nghĩa suy luận vô hạn/miễn phí mãi mãi. Chính sách thay đổi; local vẫn tốn phần cứng/vận hành.

1. Xem provider/model hiện tại trong bản cài.
2. Kiểm tra điều kiện chính thức, khu vực, quota và mục đích cho phép. Không auth không có nghĩa không hạn chế.
3. Dùng OAuth/API được hỗ trợ hoặc endpoint riêng; không mượn credential/ID của sản phẩm khác.
4. Chọn model đang bật hoặc thêm vào combo; không bắt buộc danh mục này nằm cuối.

Kiro, Qwen, iFlow và OpenCode hosted là sản phẩm upstream, không là tên Kitsune. Danh sách model/plan cũ không đảm bảo quyền hôm nay. Không đổi định danh thật của OpenCode Zen khi đổi thương hiệu gateway.

Tôn trọng reset/retry, không xoay danh tính/proxy để lách giới hạn. Không hứa chi phí không, chạy liên tục hoặc Claude phổ quát. Không bắt buộc tài khoản ByKitsune. [Định tuyến](/vi/features/smart-routing/) · [Usage](/vi/features/quota-tracking/): giá chưa rõ không miễn phí.

## OpenCode

Tiền tố `oc/` chọn tuyến Free. Ngày 3 tháng 12 năm 2026, Zen liệt kê chín model chat có giá token văn bản đầu vào và đầu ra bằng 0. Quyền truy cập phụ thuộc vào dịch vụ và tài khoản. Tuyến `ocg/` dùng gói thuê bao Go. Đơn giá tham chiếu đo mức tiêu thụ hạn ngạch của gói. Kitsune tuân thủ thời gian chờ trong `Retry-After`. [Zen](https://opencode.ai/zen/v1/models) · [Go](https://opencode.ai/zen/go/v1/models)
