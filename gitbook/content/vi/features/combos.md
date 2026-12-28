# Combo và dự phòng

Combo là một tuyến có tên do bạn đặt cho nhóm mô hình. Mỗi thành viên vẫn dùng quyền và hạn mức riêng. Chỉ thêm nhà cung cấp được phép nhận nội dung của yêu cầu, kể cả tệp đính kèm và kết quả công cụ.

## Tạo route

1. Xem danh sách mô hình đang bật cho đúng loại dịch vụ. Một ID có thể xuất hiện ở cả dịch vụ chat và tạo ảnh.
2. Trong **Combos**, tạo combo chat, ví dụ `my-route`, rồi thêm đúng ID của từng thành viên.
3. Chọn chiến lược và thứ tự. Kiểm tra riêng khả năng gọi công cụ, xử lý tài liệu và giới hạn đầu ra của từng thành viên. Tuyến có cửa sổ ngữ cảnh lớn nhất không quyết định giới hạn của cả nhóm.
4. Lưu rồi dùng tên combo trong trường `model` của ứng dụng khách. Ví dụ sau là nội dung yêu cầu `/v1/chat/completions`, không phải tệp nhập cơ sở dữ liệu:

```json
{
  "model": "my-route",
  "messages": [{ "role": "user", "content": "Hello" }],
  "stream": true
}
```

Dự phòng tuần tự chỉ chuyển sang thành viên tiếp theo nếu lỗi và [giới hạn thử lại](/vi/features/smart-routing/) cho phép. **Fusion** có thể gọi nhiều mô hình song song và dùng thêm mô hình đánh giá. Mỗi lần gọi có thể tính phí, kể cả khi chỉ một câu trả lời được hiển thị. Chỉ dùng sau khi chấp thuận các đích đến và chi phí có thể phát sinh. [Theo dõi mức sử dụng](/vi/features/quota-tracking/).

## Sắp xếp và nhóm trên `master` sau 1.1.2

- **Trong danh sách Combos**, **Move selected** chỉ đổi thứ tự hiển thị trên trình duyệt này. **Reset list order** trả danh sách về thứ tự chữ cái. Cả hai thao tác đều không thay đổi thứ tự dự phòng.
- **Trong trình sửa combo**, chọn từng dòng hoặc giữ `Shift` để chọn một dải, nhập vị trí mới vào ô **Move to position** rồi nhấn `Enter`. Vị trí đầu tiên là `1`. Các dòng đã chọn giữ nguyên thứ tự tương đối, kể cả khi trùng ID. Kiểm tra lại rồi bấm **Save**. Thứ tự này có ý nghĩa khi dự phòng tuần tự, không bắt Fusion chạy lần lượt.
- Để dùng lại các nhóm đã lưu, chọn chúng trong danh sách rồi bấm **Group selected**. Bản nháp mới liên kết đến các combo con theo thứ tự hiển thị, không sao chép mô hình hay chiến lược của chúng. Mở từng **Linked combo** để kiểm tra, sắp xếp lại nếu cần rồi đặt tên và bấm **Create**.

Với ví dụ trên, dùng `GET /v1/models/info?id=my-route&kind=llm` để xem thông tin đã có mà không thử tài khoản. Giới hạn ngữ cảnh, đầu vào và đầu ra được xét riêng trên các nhánh đủ điều kiện, kể cả nhánh lồng nhau. Các mức suy luận được liệt kê phải dùng được trên mọi nhánh đó. Thiếu một giới hạn không có nghĩa là không giới hạn.

## Giữ nguyên đầu vào cho một số combo

Trên mã nguồn `master` sau 1.1.2, mở **Token Saver → Combo exclusions**. Đặt tên quy tắc, chọn một hoặc nhiều combo chat, đánh dấu từng mục cần bỏ qua trong **Skip these savers** rồi chọn **Save rule**. Ví dụ, loại trừ Headroom và PXPIPE nếu không muốn các dịch vụ đó xử lý nội dung của combo.

Quy tắc gắn với ID combo nên vẫn có hiệu lực sau khi đổi tên. Các mục loại trừ được cộng dồn trên đường đi qua combo lồng nhau. Quy tắc không bật công cụ đã tắt, không ngăn chuyển đổi giao thức và không áp dụng chỉ vì một yêu cầu trực tiếp dùng cùng mô hình.

Nếu không lưu được sau khi người khác sửa cấu hình, tải lại và đối chiếu bản mới trước khi sửa tiếp. Nếu không xóa được combo, kiểm tra các tuyến còn tham chiếu đến nó. Đừng xóa cơ sở dữ liệu; [di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) giữ các combo đã lưu.
