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

Trong **Routing Strategy → Account selection**, chọn chiến lược chung hoặc đặt riêng ở trang nhà cung cấp. **Automatic** ưu tiên tài khoản ít yêu cầu đang xử lý, rồi xét thứ tự ưu tiên và hạn mức. **Least busy** luân phiên các tài khoản có cùng tải theo lần chọn gần nhất. **Session Sticky** ưu tiên giữ hội thoại trên cùng tài khoản. Số yêu cầu đang xử lý được tính riêng trong từng tiến trình, không phải trên toàn cụm. [Các chiến lược khác](https://github.com/ByKitsune/kitsune-router/blob/master/docs/LOAD-BALANCING.md).

Trong **Profile → Routing Strategy → Chat attempt limits**, đặt số tài khoản tối đa cho mỗi mô hình và khoảng thời gian được phép bắt đầu lần thử mới. Giới hạn chặt hơn của nhà cung cấp và combo vẫn áp dụng cho thành viên lồng nhau. Hết thời gian không cắt luồng đang trả lời. Có thể chọn **Skip transient retries on the same account** để bỏ qua lần thử lại lỗi tạm thời trên cùng tài khoản.

## Tạm dừng một kết nối trên `master` sau 1.1.2

Vào **Providers → Edit Connection → Pause routing until**, chọn một thời điểm trong tương lai theo giờ địa phương và lưu. Xóa giá trị để tiếp tục sớm. Lệnh này chỉ ảnh hưởng lần chọn mới, không hủy yêu cầu đã gửi. Khi hết hạn, tài khoản vẫn phải được bật, không bị hạn chế và đáp ứng [điều kiện hạn mức](/vi/features/quota-tracking/).

Khi có từ chối rõ ràng về quyền hoặc chính sách, hãy xử lý với nhà cung cấp, không chuyển tài khoản để lách hạn chế. Yêu cầu bị hủy, đã phát sinh sử dụng hoặc chưa rõ đã được nhận hay chưa không phải lý do để tự gửi lại. Nếu thấy `x-should-retry: false`, dừng thử lại ở máy khách. [Khắc phục sự cố](/vi/troubleshooting/) · [Kiến trúc](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md).
