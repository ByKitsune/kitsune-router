# Hạn mức miễn phí và tùy chọn local

Hạn mức dùng thử, tuyến không yêu cầu khóa nhà cung cấp và mô hình chạy trên máy bạn là ba lựa chọn khác nhau. Không lựa chọn nào bảo đảm sử dụng vô hạn. Ứng dụng khách vẫn cần khóa gateway khi gateway yêu cầu xác thực.

1. Kiểm tra điều khoản, khu vực và hạn mức của đúng dịch vụ. Kiro, Qwen, iFlow và OpenCode có chính sách riêng; gateway không cấp thêm quyền.
2. Chọn đúng ID đang bật. Kể cả khi chưa thêm tài khoản, `/v1/models` vẫn có thể liệt kê tuyến không cần khóa nhà cung cấp.
3. Nếu chỉ chấp thuận tuyến miễn phí, kiểm tra **mọi** thành viên của [combo](/vi/features/combos/), kể cả combo lồng nhau. Đừng thêm tuyến trả phí làm dự phòng nếu chưa chấp nhận chi phí đó.

Khi nhận 429, tôn trọng `Retry-After` và thời điểm đặt lại hạn mức. Không xoay tài khoản, danh tính hay proxy để lách giới hạn. Trên `master` sau 1.1.2, từ chối do chính sách hoặc chống lạm dụng không phải tín hiệu thử lại qua địa chỉ khác. [Định tuyến](/vi/features/smart-routing/) · [Theo dõi mức sử dụng](/vi/features/quota-tracking/).

## OpenCode

`oc/` chọn OpenCode Free. Dịch vụ yêu cầu phiên OpenCode đủ điều kiện. Ngày 3 tháng 12 năm 2026, [Zen](https://opencode.ai/zen/v1/models) liệt kê chín mô hình chat có giá token đầu vào và đầu ra bằng 0. Đây là số liệu tại thời điểm đó, không phải danh sách hiện hành. [Đối chiếu ngày 22 tháng 12](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-opencode-models.md) ghi nhận danh mục đã thay đổi. ID cũ còn lưu không bảo đảm truy cập được.

`ocg/` dùng [OpenCode Go](https://opencode.ai/zen/go/v1/models), không phải tuyến Free. Đơn giá tham chiếu đo mức tiêu thụ hạn mức gói, không phải hóa đơn USD. Kiểm tra [Extra Usage](https://opencode.ai/v2/docs/console/go/) trước khi dùng hết hạn mức: các yêu cầu vượt gói có thể trừ vào số dư Console.

## Ollama Local

Thêm kết nối **Ollama Local** đang hoạt động và kiểm tra mô hình đã cài trên máy chạy Ollama. Khóa phía Ollama là tùy chọn. Với embedding, giữ đúng tên và thẻ mô hình; `/v1/models/embedding` không phải danh sách các tệp đã cài. Với `/v1/audio/speech`, dùng WAV mặc định hoặc PCM thay vì MP3.

Nếu ứng dụng khách dùng giao thức Ollama Chat, trên `master` sau 1.1.2 hãy gửi `POST /v1/api/chat` đến **gateway** bằng khóa gateway. Không dùng `/api/chat` ở gốc. Mặc định phản hồi là NDJSON, mỗi dòng là một đối tượng JSON. Đặt `stream: false` nếu muốn nhận một đối tượng JSON duy nhất.

Giao thức Ollama không bảo đảm mô hình chạy tại chỗ. Nếu không muốn dữ liệu ra ngoài máy, chọn đúng ID thuộc kết nối Ollama Local và kiểm tra cả địa chỉ dịch vụ, công cụ nén và các tuyến dự phòng. Chi phí phần cứng và vận hành vẫn do bạn chịu.
