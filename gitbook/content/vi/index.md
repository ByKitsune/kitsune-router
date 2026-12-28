# Chào mừng đến với Kitsune Router

**Your models. Your routes.** Kitsune Router kết nối công cụ lập trình và SDK với các nhà cung cấp AI bạn chọn qua một gateway cục bộ. Bạn quản lý tài khoản, mô hình và thứ tự dự phòng. [ByKitsune](https://bykitsune.com) duy trì và tài trợ dự án; bạn không cần tài khoản ByKitsune. Dữ liệu cấu hình nằm trên máy của bạn, nhưng yêu cầu vẫn được gửi đến dịch vụ đã chọn.

- [Bắt đầu nhanh](/vi/getting-started/quick-start/) nếu bạn cài lần đầu. Nếu đang dùng gateway, hãy [sao lưu trước khi nâng cấp](/vi/getting-started/installation/).
- [Kết nối công cụ](/vi/integration/other-tools/) bằng khóa do gateway cấp, không dùng cookie đăng nhập bảng điều khiển hay khóa của nhà cung cấp.
- [Tạo combo](/vi/features/combos/) và [xem mức sử dụng](/vi/features/quota-tracking/) trước khi cho phép nhiều mô hình cùng xử lý một yêu cầu.

## Nhà cung cấp ByKitsune chính thức

Nếu muốn dùng dịch vụ của nhà tài trợ, chọn **Providers → Connect ByKitsune**, nhập [khóa ByKitsune](https://bykitsune.com/dashboard?tab=keys) rồi chọn **Fetch Models**. Gateway dùng xác thực Bearer với `https://api.bykitsune.com/v1`. Chọn đúng ID `bykitsune/<model-id>` được trả về. Nhãn **Official provider** không đặt thứ tự định tuyến hay cấp hạn mức.

## Trạng thái phát hành

**1.1.2** được phát hành ngày 23 tháng 12 năm 2026: [GitHub Release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) · [Gói trên npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) · [Nhật ký thay đổi](/vi/changelog/). Dùng **Bun 1.4.4 trở lên** để cài và chạy. Kiểm tra riêng thẻ và digest của ảnh container.

Nhánh `master` dùng JavaScript và Bun. Với mã nguồn sau thẻ `v1.1.2`, bạn có thể [tạm dừng một kết nối](/vi/features/smart-routing/), [tra từng lần thử](/vi/troubleshooting/) và [so sánh các khóa gateway trong khoảng ngày tự chọn](/vi/features/quota-tracking/). [Báo cáo ngày 28 tháng 12](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-28-upstream-reconciliation.md) mô tả thay đổi trong mã nguồn, không phải bản phát hành hay thông báo triển khai. Hãy kiểm tra commit đang chạy trước khi dùng các tính năng này.

| Thành phần | Định danh |
| --- | --- |
| Kho mã | [ByKitsune/kitsune-router](https://github.com/ByKitsune/kitsune-router) |
| npm | `@bykitsune/router` |
| Lệnh | `kitsune-router` |
| Khóa provider của công cụ | `kitsunerouter` |
| Image chuẩn | `ghcr.io/bykitsune/kitsune-router` |

## Khả năng và giới hạn

Gateway chuyển đổi giao thức trong phạm vi từng tuyến hỗ trợ. Nén và dự phòng không bảo đảm mức tiết kiệm hoặc dịch vụ liên tục. Giá chưa biết không có nghĩa là miễn phí. Muốn [truy cập từ xa](/vi/deployment/cloud/), hãy tự quản lý điểm truy cập HTTPS có xác thực; gateway không tự đồng bộ dữ liệu lên đám mây.

**Google có thể đình chỉ hoặc khóa vĩnh viễn tài khoản** khi dùng OAuth của Gemini CLI hoặc Antigravity qua bên thứ ba. Hai cấu hình này mặc định tắt. Đọc [điều kiện và phạm vi chấp thuận](/vi/providers/subscription/) trước khi kết nối.

Kitsune Router kế thừa mã nguồn của các dự án tiền thân (ZenRouter/9Router). Khi phân phối lại, hãy giữ giấy phép MIT và thông báo bản quyền trong [LICENSE](https://github.com/ByKitsune/kitsune-router/blob/master/LICENSE).
