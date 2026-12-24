# Rà soát giao diện quản trị

Ngày 17/12/2026, giờ Việt Nam. Báo cáo dùng dữ liệu giả lập, Chrome chạy trên Windows và máy chủ admin trong thư mục tạm. Không có tài khoản thật, mô hình AI thật hay thao tác xuất bản trong bài kiểm tra này.

## Kết quả đo

- Đã mở đủ 13 màn hình ở 375, 768, 1024 và 1440 px. Cả 52 bố cục có tiêu đề, không bị tràn ngang toàn trang và không hiện lỗi tải ở trạng thái chuẩn.
- Trước khi sửa, 51/52 bố cục có ít nhất một lỗi theo bộ kiểm tra. Tổng số lần ghi nhận điều khiển dưới 44 × 44 CSS px là 759. Sau khi sửa còn 0 trong các trạng thái đã đo. Một điều khiển có thể xuất hiện nhiều lần. Ô chọn có nhãn đủ lớn được tính theo diện tích nhãn có thể nhấn.
- Trên màn hình 375 × 812, mép trên ô soạn chat chuyển từ 934 xuống 546 px tính từ đầu trang. Nút gửi hiện trọn trong màn hình đầu tiên ở phạm vi một nhóm với mô hình sẵn sàng. Sau khi gửi câu hỏi, giao diện giữ bản nháp đang gõ cho lượt kế tiếp.
- Hộp xem ảnh đã hiển thị được ảnh dọc 900 × 1200 và ngang 1920 × 1080. Đã kiểm tra ảnh ngang ở 320 × 568, 375 × 812, 812 × 375 và 1440 × 900, kể cả kích thước thực của liên kết mở ảnh. Lỗi mất tiêu điểm khi thử lại và liên kết bị cắt khi xoay ngang đã được sửa.

## Kiểm tra từng màn hình

| Màn hình | Những gì đã kiểm tra |
| --- | --- |
| Tổng quan | Số liệu, liên kết vào nhóm, mở và đóng menu bằng bàn phím, giữ giao diện tối sau khi tải lại. |
| Dữ liệu từng nhóm | Lọc tên tiếng Việt không dấu, mở chat đúng nhóm. Hủy yêu cầu tác vụ cho tất cả nhóm sau khi thấy thông báo bộ lọc chỉ ảnh hưởng danh sách hiển thị. |
| Tin nhắn | Tìm nội dung, quay lại hoặc tiến tới bằng trình duyệt, mở đúng hồ sơ từ người gửi. |
| Thư viện media | Trạng thái trống, đường dẫn tới tiến độ thu thập, tệp có tên rất dài, ảnh tải chậm, lỗi 503, thử lại và đổi nhóm. |
| Hồ sơ thành viên | Lọc trong trang theo tên, @username, ID. Tên trống, chỉ có @username, chưa có bài phân tích, avatar chữ, thử lại ảnh, mở cây và giữ riêng tên theo nhóm. |
| Chat kho dữ liệu | Xem câu hỏi ngay khi gửi, theo dõi thời gian, mở nguồn và phạm vi khi đang chờ, dừng lượt, chuyển nhóm, thử lại khi mạng lỗi, giữ bản nháp riêng. Nút Avatar chỉ điền câu hỏi và chỉ hiện trong từng nhóm. |
| Kho tri thức | Thu nhỏ đến 10%, trở lại 100%, chuyển 2D, bật tắt nhãn, chuyển toàn cảnh về một nhóm và ẩn thao tác nhóm khi xem toàn cảnh. |
| Kiểm tra RAG | Gửi truy vấn mẫu tới bộ truy hồi cục bộ, kiểm tra các bước truy hồi và giữ từ khóa đang tìm. |
| Chẩn đoán | Chạy kiểm tra trong môi trường giả lập và xem từng kết quả. |
| Tiến độ thu thập | Mở từ thư viện trống, giữ nguyên nhóm và hiển thị các mốc đọc dữ liệu. |
| Trung tâm tác vụ | Lọc từ khóa, tắt tự cập nhật và kiểm tra trạng thái tạm dừng. |
| Quy trình | Thêm, đổi thứ tự bước, bảo vệ thay đổi chưa lưu, mô phỏng 5 bước, mở lịch sử, chuyển sang luồng trả lời. Máy chủ tạm chỉ nhận hai thao tác lưu và thử. |
| Cấu hình | Kiểm tra bố cục danh sách cấu hình chỉ đọc và điều hướng trên bốn kích thước. |

## Bằng chứng

- [Điện thoại trước khi sửa](../../.gstack/design-reports/screenshots/before/sheet-375.jpg) · [Điện thoại sau khi sửa](../../.gstack/design-reports/screenshots/after/sheet-375.jpg) · [Máy tính](../../.gstack/design-reports/screenshots/after/sheet-1440.jpg)
- [Soạn câu hỏi](../../.gstack/design-reports/screenshots/after/chat-375.jpg) · [Ảnh trong hồ sơ](../../.gstack/design-reports/screenshots/after/profile-detail.jpg) · [Thử lại ảnh](../../.gstack/design-reports/screenshots/after/preview-error.jpg) · [Xoay ngang](../../.gstack/design-reports/screenshots/after/preview-812.jpg)
- [Kết quả đo](../../.gstack/design-reports/screenshots/after/checks.json) · [Kịch bản thao tác](../../.gstack/design-reports/screenshots/after/flow-checks.json) · [Kiểm tra bot và image](../037-member-photo-requests/verification.md)

## Chạy lại trên máy có sẵn Chrome và Playwright

Từ thư mục gốc của dự án trong PowerShell, dùng bản build hiện tại và đặt PLAYWRIGHT_ROOT tới thư mục đã có Playwright.

```powershell
$env:PLAYWRIGHT_ROOT = "$HOME/.agents/skills/gstack"
node specs/036-admin-usability/browser-check.mjs
```

Có thể thêm đối số `identity`, `draft` hoặc `viewer` để chạy riêng một kịch bản. Các tệp ảnh nằm trong thư mục báo cáo cục bộ. Chưa kiểm tra trên thiết bị iOS, Android thật hoặc bằng trình đọc màn hình. Kiểm tra kích thước điều khiển không phải chứng nhận WCAG. Mẫu cơ sở dữ liệu và kết nối giả lập không chứng minh độ bao phủ của lịch sử nhóm thật.
