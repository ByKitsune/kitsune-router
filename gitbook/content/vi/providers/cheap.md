# API-key và lựa chọn chi phí

“Giá rẻ” là tên nhóm tài liệu, không phải cam kết giá hay thứ tự ưu tiên. Cùng một tên mô hình có thể có ID, giới hạn và đơn giá khác nhau giữa API trực tiếp, đại lý và gói lập trình.

1. Kiểm tra quyền sử dụng, khu vực, hạn mức và biểu phí tại nhà cung cấp. Tạo khóa theo quy trình của họ.
2. Trong **Providers**, chọn đúng sản phẩm và loại dịch vụ. Với máy chủ tương thích, nhập URL cơ sở đầy đủ, gồm tiền tố đường dẫn cần thiết. Không chèn khóa, thông tin đăng nhập, chuỗi truy vấn hoặc `#fragment` vào URL. Dùng HTTPS cho máy chủ từ xa.
3. Lưu khóa trong kết nối của nhà cung cấp. Kiểm tra đúng URL và tài khoản trước khi lấy danh mục. Chọn ID của đúng loại dịch vụ; việc thấy tên trong danh mục không chứng minh tài khoản được gọi mô hình.
4. Cấp **khóa gateway riêng** cho ứng dụng khách. Không dùng khóa của nhà cung cấp, cookie quản trị hoặc `API_KEY_SECRET` làm khóa gọi gateway.

Trên `master` sau 1.1.2, kiểm tra thông tin xác thực không tự chuyển sang gọi mô hình tính phí để lấy kết quả. Nếu chưa xác minh được, kiểm tra URL, quyền đọc danh mục và tình trạng dịch vụ. **Thử mô hình thực sự có thể mất phí**; chỉ bấm thử khi chấp thuận. Nếu điểm cuối riêng bị thiếu hoặc sai, sửa kết nối thay vì gửi khóa đó đến API công khai khác.

Với mô hình chat tùy chỉnh trên nút tương thích OpenAI, mở **Upstream API**. Chọn **Chat Completions** hoặc **Responses API** nếu mô hình chỉ dùng một giao thức. **Match Chat and Responses clients** giữ giao thức gốc của hai loại máy khách đó; các loại khác vẫn dùng mặc định của nút. Chọn **Provider default** để bỏ thiết lập riêng. Lưu trước khi thử. Thay đổi này chỉ áp dụng cho mô hình đã chọn, không đổi URL hay khóa.

Với **Vertex AI**, kiểm tra dự án, khu vực, nhà phát hành và quyền của tài khoản Google. Các mô hình Claude được hỗ trợ dùng Messages và cần thông tin xác thực Google phù hợp, không dùng khóa API đơn thuần. Với mô hình Chat của đối tác, giữ đầy đủ phần tên nhà phát hành trong ID được liệt kê. Việc chọn tuyến không tự kích hoạt mô hình hoặc cấp giấy phép.

## Nhà cung cấp ByKitsune chính thức

Nếu chọn ByKitsune, mở **Providers → Connect ByKitsune**, nhập khóa từ [trang quản lý khóa](https://bykitsune.com/dashboard?tab=keys), rồi chọn **Fetch Models**. API `https://api.bykitsune.com/v1` dùng xác thực Bearer. Dùng đúng tuyến `bykitsune/<model-id>` được trả về. Vị trí của nhà tài trợ trong danh sách không ảnh hưởng thứ tự dự phòng.

## Giá thực tế

So sánh giá đầu vào, đầu ra, bộ nhớ đệm, độ dài ngữ cảnh và mức tốc độ thực nhận tại thời điểm dùng. Giá theo ảnh, ký tự hoặc giờ âm thanh không phải giá mỗi triệu token. Ví dụ, AssemblyAI tính theo thời lượng âm thanh gửi lên và có thể tính thêm cho nhiều kênh hoặc tính năng bổ sung.

Trên `master` sau 1.1.2, khoản phí do nhà cung cấp báo và ước tính theo đơn giá được ghi riêng. Ví dụ, không thể suy ra chi phí [video Gemini](/vi/integration/other-tools/) chỉ từ số giây nếu thiếu số token của từng loại đầu ra. Một khoản phí đã ghi cũng không cho biết số token đầu vào hay đầu ra bị thiếu.

Giá chưa biết không phải 0. Mỗi lần gọi trong [combo](/vi/features/combos/) có thể phát sinh chi phí. Xem [ước tính và giá đã ghi](/vi/features/quota-tracking/) rồi đối chiếu với hóa đơn. Giữ riêng `DATA_DIR` và bản sao lưu; không phải mọi khóa đều được bảo đảm mã hóa khi lưu. [Cài đặt](/vi/getting-started/installation/).
