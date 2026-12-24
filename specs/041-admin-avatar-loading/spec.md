# Hiển thị ảnh và tốc độ quản trị

## User scenarios
- P1. Mở Thành viên hoặc Tin nhắn và thấy ảnh đại diện đã được phép xem. Khi danh sách hoàn thiện, giữ ảnh đã tải nếu nguồn vẫn hợp lệ.
- P1. Nhận phản hồi sớm khi mở nhóm, chuyển trang và quay lại. Không chờ xử lý cả kho để hiển thị dữ liệu đã xác nhận.
- P2. Khi không lấy được ảnh, vẫn thấy tên, ký hiệu thay thế và có thể thử lại. Không kết luận danh tính từ hình ảnh.

## Requirements
- FR-001. Kiểm tra đúng tài khoản, nhóm, người gửi và tin nguồn. Tôn trọng nhóm bị chặn, nguồn xóa, nội dung bảo vệ và opt-out khi đọc và trả dữ liệu.
- FR-002. Phân biệt lỗi tạm thời và nguồn không có ảnh. Không dùng ảnh của người khác hay tìm dữ liệu qua một tài khoản khác.
- FR-003. Giữ thứ tự, giới hạn, phân trang, khả năng hủy, bộ lọc và trạng thái đang mở. Không nhân số liệu hoặc trả dữ liệu cũ sau khi người dùng đổi nhóm.
- NFR-001. Giữ nguyên phiên, cài đặt dịch vụ, schema và quyền. Không gửi tin, tệp hoặc lệnh vào Telegram. Không lưu dữ liệu nhận diện vào báo cáo.

## Clarification
Đo riêng các mục đã tải, ảnh lấy được và ảnh hiển thị thực tế trong Chrome. Ảnh Telegram phụ thuộc quyền xem của tài khoản hiện có. Không lấy ảnh từ đăng ký khuôn mặt.

## Success criteria
Đo cùng một nhóm trước và sau, so sánh thời gian danh sách đầu, danh sách đầy đủ, ảnh đầu tiên và số ảnh nhìn thấy. Kiểm tra độc lập tệp bị xóa, quyền, lỗi ảnh và tình huống phản hồi muộn. Đo lại thao tác thu gọn với thay đổi của 040.
