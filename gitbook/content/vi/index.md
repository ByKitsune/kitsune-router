# Chào mừng đến với Kitsune Router

**Kitsune Router 1.1.1**. Trước khi cài, hãy kiểm tra thẻ phát hành, phiên bản gói npm và thẻ ảnh container. [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

**Your models. Your routes.** Gateway AI ưu tiên cục bộ, trung lập giữa nhà cung cấp, do [ByKitsune](https://bykitsune.com) duy trì/tài trợ. Bạn chọn mô hình, tài khoản và thứ tự dự phòng; không bắt buộc tài khoản ByKitsune hay mua API hosted. Yêu cầu vẫn gửi tới upstream đã cấu hình, không phải suy luận offline.

## Nhà cung cấp ByKitsune chính thức

ByKitsune được làm nổi bật là nhà cung cấp chính thức ở đầu danh sách. Trong **Providers**, chọn **Connect ByKitsune**, thêm khóa từ [trang khóa ByKitsune](https://bykitsune.com/dashboard?tab=keys), rồi chọn **Fetch Models**. API dùng `https://api.bykitsune.com/v1` với xác thực Bearer; dùng các route `bykitsune/<model-id>` được trả về. Bạn vẫn chọn tài khoản và thứ tự định tuyến.

Tích hợp này thuộc mã nguồn hiện tại.

## Trạng thái phát hành

[Thay đổi trong 1.1.1](/vi/changelog/)

| Thành phần | Định danh |
| --- | --- |
| Kho mã | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm | `@bykitsune/router` |
| Lệnh | `kitsune-router` |
| Khóa provider của công cụ | `kitsunerouter` |
| Image chuẩn | `ghcr.io/bykitsune/kitsune-router` |

## Khả năng và giới hạn

Chuyển đổi giao thức theo giới hạn từng route, combo/tài khoản tùy chọn, SQLite cục bộ và nén tùy chọn. Không đảm bảo hạn mức vô tận, tỷ lệ tiết kiệm cố định hoặc hoạt động liên tục. Ước tính không phải hóa đơn; chưa rõ không phải miễn phí. Đồng bộ cũ đã bỏ; truy cập từ xa là dịch vụ HTTPS có xác thực do bạn quản lý.

[Bắt đầu](/vi/getting-started/quick-start/) · [Cài đặt](/vi/getting-started/installation/) · [Tích hợp](/vi/integration/other-tools/) · [Di chuyển](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md). Giữ giấy phép MIT, thông báo bản quyền và công lao ZenRouter/9Router: [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE).
