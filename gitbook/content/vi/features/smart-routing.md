# Định tuyến thông minh

Bạn chọn mô hình, tài khoản và thứ tự dự phòng. Gateway không bắt buộc dùng thuê bao trước tuyến miễn phí, không ưu tiên nhà tài trợ và không yêu cầu tài khoản ByKitsune.

## Chọn route và dự phòng

Nếu chỉ định một mô hình, gateway chọn tài khoản đủ điều kiện của nhà cung cấp đó, không tự chuyển sang mô hình khác. Muốn dự phòng giữa nhiều mô hình, hãy [tạo combo](/vi/features/combos/). Ví dụ với combo tuần tự:

```text
Yêu cầu my-route
  → thành viên A đã cấu hình → tài khoản phù hợp
  → nếu lỗi cho phép thử tiếp và còn lượt: chọn tài khoản khác
  → chuyển sang thành viên B nếu được phép; nếu không, trả lỗi
```

## Chọn tài khoản và giới hạn số lần thử

Mở **Settings → Routing Strategy** trên `master` sau 1.1.2 hoặc **Profile → Routing Strategy** trên bản 1.1.2. Trong **Account selection**, chọn chiến lược chung hoặc đặt riêng ở trang nhà cung cấp. **Automatic** ưu tiên tài khoản ít yêu cầu đang xử lý, rồi xét thứ tự ưu tiên và hạn mức. **Least busy** luân phiên các tài khoản có cùng tải theo lần chọn gần nhất. **Session Sticky** ưu tiên giữ hội thoại trên cùng tài khoản. Số yêu cầu đang xử lý được tính riêng trong từng tiến trình, không phải trên toàn cụm. [Các chiến lược khác](https://github.com/ByKitsune/kitsune-router/blob/master/docs/LOAD-BALANCING.md).

Trong **Chat attempt limits**, đặt số tài khoản tối đa cho mỗi mô hình và khoảng thời gian được phép bắt đầu lần thử mới. Giới hạn chặt hơn của nhà cung cấp và combo vẫn áp dụng cho thành viên lồng nhau. Hết thời gian không cắt luồng đang trả lời. Có thể chọn **Skip transient retries on the same account** để bỏ qua lần thử lại lỗi tạm thời trên cùng tài khoản. Gateway không gửi cùng lúc một yêu cầu tính phí đến nhiều tài khoản để lấy câu trả lời nhanh nhất.

## Tạm dừng một kết nối trên `master` sau 1.1.2

Vào **Providers → Edit Connection → Pause routing until**, chọn một thời điểm trong tương lai theo giờ địa phương và lưu. Xóa giá trị để tiếp tục sớm. Lệnh này chỉ ảnh hưởng lần chọn mới, không hủy yêu cầu đã gửi. Khi hết hạn, tài khoản vẫn phải được bật, không bị hạn chế và đáp ứng [điều kiện hạn mức](/vi/features/quota-tracking/).

Đồng hồ tạm dừng khác với thời gian chờ tự động sau lỗi. Trong danh sách tài khoản, bạn có thể lọc theo trạng thái hoặc mã HTTP, sắp xếp rồi giữ `Shift` để chọn một dải trên trang hiện tại. Kiểm tra những dòng đang hiển thị trước khi thao tác hàng loạt. Sắp xếp để xem không thay đổi ưu tiên định tuyến.

## Khi cả nhóm phải chờ

Trên `master` sau 1.1.2, nếu tất cả tài khoản phù hợp đều đã được xác nhận hết hạn mức và còn **hơn 5 phút** mới đến lần đặt lại sớm nhất, Chat, Responses và Messages trả 429 kèm `x-should-retry: false`, không có `Retry-After`. Dừng vòng lặp ở máy khách. Không suy ra tình trạng này chỉ từ một lỗi 429 hoặc một khoảng chờ dài.

Với Chat trực tiếp, người vận hành có thể đặt `KITSUNE_ROUTER_POOL_WAIT_MS` để chờ một lần trước khi gửi nếu biết khi nào nhóm có thể dùng lại. Tối đa 30 giây và 64 yêu cầu chờ trên mỗi máy chủ. Tùy chọn này không trì hoãn dự phòng combo hay bỏ qua điều kiện chọn tài khoản. `KITSUNE_ROUTER_COMPUTED_COOLDOWN_MAX_MS` chỉ giới hạn thời gian chờ do gateway tự tính, không rút ngắn thời hạn nhà cung cấp báo về.

Khi có từ chối rõ ràng về quyền hoặc chính sách, hãy xử lý với nhà cung cấp, không chuyển tài khoản để lách hạn chế. Yêu cầu bị hủy, đã phát sinh sử dụng hoặc chưa rõ đã được nhận hay chưa không phải lý do để tự gửi lại. Nếu thấy `x-should-retry: false`, dừng thử lại ở máy khách. [Khắc phục sự cố](/vi/troubleshooting/) · [Kiến trúc](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md).
