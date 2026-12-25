# Công cụ khác và SDK

Với ứng dụng tương thích OpenAI, đặt URL cơ sở `http://localhost:20128/v1` hoặc URL HTTPS của gateway bạn quản lý. Dùng khóa do **Endpoint → API Keys** cấp. Không gửi cookie quản trị, khóa API của nhà cung cấp hay token làm mới OAuth cho ứng dụng khách. Không nhúng khóa vào mã JavaScript công khai chạy trong trình duyệt.

## Python

Đặt `KITSUNE_ROUTER_API_KEY` và `KITSUNE_ROUTER_MODEL` trong môi trường riêng của tiến trình Python. Biến thứ hai chứa ID chính xác từ `/v1/models` hoặc tên combo đã tạo. **Ví dụ gửi yêu cầu thật và có thể mất phí.** `max_retries=0` tránh để SDK tự gửi lại khi kết quả chưa rõ.

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:20128/v1",
    api_key=os.environ["KITSUNE_ROUTER_API_KEY"],
    max_retries=0,
)
response = client.chat.completions.create(
    model=os.environ["KITSUNE_ROUTER_MODEL"],
    messages=[{"role": "user", "content": "Hello"}],
)
print(response.choices[0].message.content)
```

Nếu máy chủ tương thích chỉ trả SSE, có thể bật **Force streaming upstream** cho nút Chat Completions hoặc Responses. Tùy chọn áp dụng cho mọi khóa trên nút đó, không áp dụng cho embedding. Ứng dụng không yêu cầu truyền theo luồng vẫn nhận một phản hồi JSON. Nếu luồng bị cắt sau khi dịch vụ đã nhận tác vụ, kiểm tra [mức sử dụng](/vi/features/quota-tracking/) trước khi thử lại.

## OpenCode

Tên lệnh là `kitsune-router`; định danh nhà cung cấp tùy chỉnh trong OpenCode là `kitsunerouter`. V1 dùng `provider.kitsunerouter` với `npm` và `options`; V2 dùng `providers.kitsunerouter` với `package` và `settings`. Gộp vào cấu hình sẵn có, không trộn hai cấu trúc. Nếu cả `opencode.json` và `opencode.jsonc` tồn tại, sao lưu và chọn một tệp có hiệu lực trước khi dùng mẫu trên bảng điều khiển.

Chạy `opencode models` để xem tên đã đăng ký. Nếu gateway trả về `provider/team/model`, tên đầy đủ trong OpenCode là `kitsunerouter/provider/team/model`. Chỉ dùng `kitsunerouter/my-route` sau khi đã tạo combo đó. Không nhầm ứng dụng khách này với [các dịch vụ OpenCode Free và Go](/vi/providers/free/). [Mẫu cấu hình V1 và V2](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md#opencode).

## Gemini và ứng dụng dùng API gốc

Trên `master` sau 1.1.2, kết nối **Gemini dùng khóa API** có thể xử lý `POST /v1beta/models/<id>:countTokens`, `:embedContent` và `:batchEmbedContents` với mô hình đã đăng ký và đang bật cho tài khoản. Máy khách gửi khóa **gateway** trong `x-goog-api-key`; khóa Google nằm ở kết nối trong **Providers**. Đếm token vẫn chuyển nội dung đến dịch vụ, không phải phép tính ngoại tuyến.

Dùng mô hình embedding cho hai thao tác tạo vector. Mỗi lô chứa từ 1 đến 100 mục cùng mô hình với đường dẫn. Nếu nhận 400, kiểm tra ID trong nội dung và từng mục; nếu nhận 404, kiểm tra đúng loại mô hình và phương thức. Không suy rộng hỗ trợ sang tài khoản OAuth, Workspace hoặc Vertex AI. [Cảnh báo khi dùng OAuth của Google](/vi/providers/subscription/).

## Sửa ảnh

Trên mã nguồn sau 1.1.2, `/v1/images/edits` nhận JSON hoặc multipart cho các tuyến hỗ trợ. Khi chuyển ảnh tham chiếu thành dữ liệu nội tuyến, giới hạn là 16 lượt xuất hiện, tối đa 10 MiB mỗi ảnh và 32 MiB sau giải mã cho cả lô. Một URL lặp lại chỉ cần tải một lần trong yêu cầu nhưng mỗi vị trí vẫn được tính. Gateway tải tối đa ba ảnh đồng thời.

Nếu URL bị từ chối do chính sách mạng, dùng tệp cục bộ được phép thay vì tắt kiểm tra địa chỉ hoặc chuyển hướng. Nếu không rõ yêu cầu sửa ảnh đã được nhận chưa, kiểm tra tác vụ ở nhà cung cấp trước khi gửi lại để tránh trả phí hai lần.

[JavaScript và các công cụ khác](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Khắc phục](/vi/troubleshooting/) · [Di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
