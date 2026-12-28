# Câu hỏi thường gặp

## Kitsune Router là gì?

Kitsune Router là gateway AI chạy trên máy của bạn, do [ByKitsune](https://bykitsune.com) duy trì và tài trợ. Bạn chọn dịch vụ nhận yêu cầu. Gateway không tự gửi yêu cầu suy luận tới nhà tài trợ.

## Nên cài bản phát hành hay dùng `master`?

[Bản phát hành 1.1.2](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) và [gói 1.1.2 trên npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) dùng Bun 1.4.4 trở lên. Cài và chạy bằng Bun. Muốn dùng sửa đổi sau thẻ này, chẳng hạn hẹn giờ tạm dừng định tuyến, hãy [dựng mã nguồn JavaScript](/vi/getting-started/installation/) và ghi lại commit. Số phiên bản gói không cho biết mã nguồn sau phát hành đã được triển khai hay chưa. [Kiểm tra ảnh container riêng](/vi/deployment/cloud/).

## Bắt buộc tài khoản/thứ tự?

Không cần tài khoản ByKitsune. Bạn tự chọn tài khoản và thứ tự trong [combo](/vi/features/combos/). Quyền của từng tài khoản vẫn phụ thuộc nhà cung cấp. Đặc biệt, **Google có thể đình chỉ hoặc khóa vĩnh viễn tài khoản** nếu dùng OAuth của Gemini CLI hoặc Antigravity qua bên thứ ba. Hai cấu hình này mặc định tắt và [yêu cầu chấp thuận rõ ràng](/vi/providers/subscription/).

## Vì sao đăng nhập được nhưng ứng dụng khách nhận 401?

Phiên trình duyệt dùng cho bảng điều khiển. Ứng dụng khách cần khóa do **Endpoint → API Keys** cấp. Khóa API hoặc token OAuth của nhà cung cấp chỉ dành cho kết nối trong **Providers**. Kiểm tra đúng URL và khóa gateway đang hoạt động trước khi đăng nhập lại với nhà cung cấp. Không dùng `JWT_SECRET` hay `API_KEY_SECRET` thay cho khóa gateway.

## Miễn phí/vô hạn?

Giấy phép MIT áp dụng cho phần mềm, không cấp hạn mức suy luận. Thử mô hình, gọi công cụ nhiều lượt hoặc dùng nhiều thành viên Fusion có thể phát sinh phí. [Ước tính chưa đầy đủ](/vi/features/quota-tracking/) không phải 0 và giá API quy đổi không phải hóa đơn thuê bao.

## Đếm token có gửi nội dung ra ngoài không?

Trên `master` sau 1.1.2, điều này phụ thuộc vào thao tác:

- `POST /v1/messages/count_tokens` ước tính phần văn bản ngay trên gateway. Kết quả không phải số token tính phí.
- `POST /v1/responses/input_tokens` gửi dữ liệu đến OpenAI để đếm. Cần mô hình Responses được hỗ trợ và kết nối trực tiếp bằng khóa API OpenAI. Dùng văn bản hoặc tin nhắn văn bản ngay trong yêu cầu và các tùy chọn hàm được hỗ trợ. Không dùng tham chiếu đã lưu, tệp, dữ liệu đa phương tiện, công cụ do dịch vụ lưu trữ hay tham số tạo câu trả lời. Tuyến Codex, combo và nút tương thích không dùng được phép đếm này. Nếu không đếm được, gateway trả lỗi thay vì gọi mô hình để tạo câu trả lời.
- Với [Gemini dùng khóa API](/vi/integration/other-tools/), `:countTokens` cũng gửi nội dung cho nhà cung cấp.

## Có thể xem trước mà không gọi nhà cung cấp không?

Trên `master` sau 1.1.2, Translator chỉ hoạt động khi người vận hành bật `ENABLE_TRANSLATOR=true`. Nội dung xem trước được xử lý trên máy chủ gateway bằng thông tin xác thực giả lập, không phải chỉ trong trình duyệt. Chọn dữ liệu mẫu đã loại bỏ bí mật. Chỉ bấm **Send** nếu chấp thuận gửi đến nhà cung cấp thật và chịu phí có thể phát sinh. Bảo vệ cả tệp tải về và bản ghi cũ nếu có.

## Định danh nào đổi?

Tên gói là `@bykitsune/router`, lệnh là `kitsune-router`, định danh nhà cung cấp tùy chỉnh là `kitsunerouter`. Các tùy chọn mới dùng tiền tố `KITSUNE_ROUTER_*`, tiêu đề mở rộng dùng `x-kitsune-router-*`. `/v1/*`, `/v1beta/*` và cổng 20128 giữ nguyên. Đừng xóa cấu hình công cụ cũ; hãy [gộp các thiết lập cần thay](/vi/integration/other-tools/).

## Dữ liệu và cloud?

Cấu hình và lịch sử nằm tại `${DATA_DIR}/db/data.sqlite`. Không có đồng bộ đám mây tự động. Đường hầm truy cập từ xa không tạo bản sao lưu. Schema 8 che khóa trong lịch sử, không mã hóa toàn bộ dữ liệu. Dừng mọi tiến trình ghi và sao lưu cả thư mục riêng cùng môi trường của dịch vụ trước khi [di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).

Sao lưu hoặc khôi phục trong **Profile** (**Settings** trên `master` sau 1.1.2) cần phiên quản trị, mật khẩu hiện tại và một khóa gateway đang hoạt động. Giữ kín tệp tải về vì nó có thể chứa thông tin xác thực. Bản xuất cơ sở dữ liệu không thay thế bản sao đầy đủ các tệp khóa và chứng chỉ. Đăng nhập lại sau khi khôi phục. [Hướng dẫn vận hành](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md).
