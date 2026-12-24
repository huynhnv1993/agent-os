# Kế hoạch

## Summary
Ghi nhận trạng thái HTTP, ảnh thực sự hiển thị, độ trễ trên cùng trang. So sánh kết quả đọc hệ thống tệp và trạng thái Telegram qua dịch vụ đã được cấu hình. Dùng dữ liệu giả lập để thử lỗi.

## Technical context and constitution
Giữ xác thực tại máy chủ, kiểm tra đường dẫn chuẩn, bằng chứng người gửi và quyền trước khi trả kết quả. Dùng bộ nhớ tạm có giới hạn nếu cần, tránh thay đổi dữ liệu lưu trữ. Tránh tăng tải Telegram và quét trùng kho.

## Project structure
Đo tại specs/041-admin-avatar-loading, kiểm tra thành phần trong src/admin, src/admin/web và bộ đọc ảnh Telegram hiện có. Đóng gói cùng 040 chỉ sau khi kiểm tra độc lập.
