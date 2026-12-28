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

## Pi, Hermes và jcode

Trên `master` sau 1.1.2, **CLI Tools** chỉnh tệp trên máy chạy gateway, không cài đặt hay đăng nhập thay cho bạn. Sao lưu hồ sơ trước khi bấm **Apply**. Nếu công cụ chạy trên máy khác, dùng **Manual Config** tại máy đó. Tên biến trong ví dụ không phải khóa thật; cấp khóa gateway cho đúng địa chỉ và giữ kín tệp chứa khóa.

- **Pi:** chọn từng mô hình hoặc **Add all active models**. Kiểm tra đầu vào văn bản/ảnh, khả năng suy luận, các mức suy nghĩ và giới hạn ngữ cảnh, đầu ra của từng mô hình. Mặc định Pi dùng `~/.pi/agent/models.json`; nếu đặt `PI_CODING_AGENT_DIR`, dùng đường dẫn tuyệt đối đến thư mục chứa `models.json`. Việc thêm mô hình không gọi suy luận.
- **Hermes:** chọn đúng hồ sơ mặc định hoặc hồ sơ có tên trong **Hermes profile** trước khi xem, áp dụng hoặc đặt lại cấu hình. Thư mục gốc là `~/.hermes` hoặc đường dẫn tuyệt đối trong `HERMES_HOME`. Không dùng chung khóa giữa các đích khác nhau.
- **jcode:** chọn một hoặc nhiều mô hình. Đặt mô hình muốn dùng mặc định ở vị trí đầu tiên, rồi kiểm tra lại danh sách trước khi lưu.

Phiên bản do nhà phát hành công bố trong **CLI Tools** chỉ để tham khảo. Thông tin này không cấp quyền truy cập và không phải hướng dẫn thay đổi định danh ứng dụng khi gửi yêu cầu.

## Gemini và ứng dụng dùng API gốc

Trên `master` sau 1.1.2, kết nối **Gemini dùng khóa API** có thể xử lý `POST /v1beta/models/<id>:countTokens`, `:embedContent` và `:batchEmbedContents` với mô hình đã đăng ký và đang bật cho tài khoản. Máy khách gửi khóa **gateway** trong `x-goog-api-key`; khóa Google nằm ở kết nối trong **Providers**. Đếm token vẫn chuyển nội dung đến dịch vụ, không phải phép tính ngoại tuyến.

Dùng mô hình embedding cho hai thao tác tạo vector. Mỗi lô chứa từ 1 đến 100 mục cùng mô hình với đường dẫn. Nếu nhận 400, kiểm tra ID trong nội dung và từng mục; nếu nhận 404, kiểm tra đúng loại mô hình và phương thức. Không suy rộng hỗ trợ sang tài khoản OAuth, Workspace hoặc Vertex AI. [Cảnh báo khi dùng OAuth của Google](/vi/providers/subscription/).

**Video Gemini trên `master` sau 1.1.2:** các ID xem trước Veo 3.1 đã ngừng trên Gemini Developer API trả 410. Gateway không tự chuyển yêu cầu sang mô hình tính phí. Nếu được phép và chấp nhận chi phí, chọn riêng `gemini/gemini-omni-1.2-flash` với khóa API Gemini trực tiếp và gửi JSON đến `POST /v1/videos/generations`.

- Chỉ dùng `prompt` văn bản tối đa 8 KiB. Có thể đặt `duration` là số giây nguyên từ 3 đến 10, `aspect_ratio` là `16:9` hoặc `9:16`, `resolution` là `360p` hoặc `720p`.
- Khi thành công, `data[0].url` chứa trực tiếp video MP4 dạng URL dữ liệu, tối đa 4 MiB sau giải mã, trong phản hồi JSON tối đa 6 MiB. Không có mã tác vụ để thăm dò. Tuyến này không hỗ trợ tệp, chỉnh sửa hay khóa chống gửi trùng. Không tự gửi lại nếu chưa rõ kết quả. `store: false` không bảo đảm nhà cung cấp không lưu dữ liệu.

## Sửa ảnh

Trên mã nguồn sau 1.1.2, `/v1/images/edits` nhận JSON hoặc multipart cho các tuyến hỗ trợ. Khi chuyển ảnh tham chiếu thành dữ liệu nội tuyến, giới hạn là 16 lượt xuất hiện, tối đa 10 MiB mỗi ảnh và 32 MiB sau giải mã cho cả lô. Một URL lặp lại chỉ cần tải một lần trong yêu cầu nhưng mỗi vị trí vẫn được tính. Gateway tải tối đa ba ảnh đồng thời.

Nếu URL bị từ chối do chính sách mạng, dùng tệp cục bộ được phép thay vì tắt kiểm tra địa chỉ hoặc chuyển hướng. Nếu không rõ yêu cầu sửa ảnh đã được nhận chưa, kiểm tra tác vụ ở nhà cung cấp trước khi gửi lại để tránh trả phí hai lần.

[JavaScript và các công cụ khác](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Khắc phục](/vi/troubleshooting/) · [Di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
