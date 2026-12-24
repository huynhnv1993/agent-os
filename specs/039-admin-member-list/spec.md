# Feature Specification: Xem sớm danh sách thành viên

**Feature Directory**: `specs/039-admin-member-list`
**Status**: In progress

## User Scenarios & Testing
- P1. Chủ sở hữu mở hồ sơ, lọc người gửi gần đây và xem avatar trước khi quét xong kho.
- P1. Giữ đúng nhóm, từ khóa, vị trí gõ và hồ sơ đã mở khi bổ sung dữ liệu.
- P2. Đổi nhóm khi tải, thử lại sau lỗi tạm thời và phân trang khi kết quả đã ổn định.

## Requirements
- FR-001. Đọc trước tối đa 64 tin gần nhất. Nếu còn dữ liệu thì chỉ hiện người có tin nguồn trong lượt đầu, ghi rõ kết quả tạm và tự đọc lại theo giới hạn hiện có. Giữ hành vi mặc định của API cũ.
- FR-002. Danh sách cuối dùng đúng thứ tự và con trỏ cũ. Không cộng dồn số tin giữa hai lượt. Tên, ảnh và trạng thái đăng ký khuôn mặt là thông tin riêng biệt.
- FR-003. Khi chuyển nhóm hoặc trang, hủy yêu cầu đọc ở trình duyệt và dừng máy chủ trước lô tệp tiếp theo. Lỗi tạm thời cho phép thử lại. Mất quyền hoặc hết phiên phải đóng ảnh và xóa kết quả tạm.
- FR-004. Khi Telegram còn đang trả tên, phân biệt trạng thái đang tìm với không có kết quả. Tên trả về phải lọc được ngay cả khi một tài khoản khác trong cùng lượt còn chậm. Giữ vị trí gõ khi mở hồ sơ từ tin nhắn.
- FR-005. Dùng mã tin đã đọc cho tên và ảnh người gửi. Với chính tài khoản thu thập, cho phép tra theo ID sau khi kiểm tra quyền của tài khoản trong nhóm. Không quét lại kho để tìm tin của chủ tài khoản chưa gửi tin.
- FR-006. Tiếp tục cho xem hồ sơ từ dữ liệu hợp lệ khi tra tên lỗi tạm thời, cho phép thử lại phần tên và thông báo rõ những tên còn thiếu. Đóng dữ liệu nhóm khi máy chủ báo hết phiên hoặc mất quyền đọc nhóm.
- NFR-001. Giữ giới hạn đọc và kiểm tra quyền của từng nguồn. Không lưu thêm dữ liệu, suy đoán danh tính từ ảnh hay gửi tin vào nhóm.

## Clarification
Lượt đọc nhanh phục vụ trang đầu và điều hướng đến người gửi. Kết quả cuối là trang hiện có, tối đa 50 người trong phạm vi 5.000 tin. Một người có thể chuyển sang trang sau hoặc mất quyền hiển thị. Không giữ lại hồ sơ vắng mặt trong trang cuối.

## Success Criteria
- Kiểm tra trên Chrome khi lượt đọc thứ hai bị giữ lại, gồm ô lọc, hồ sơ, ảnh, lỗi 503, 401, thay đổi nhóm và trang sau.
- Đo riêng lượt đầu và lượt đầy đủ trên cùng kho chỉ đọc. Không lưu ảnh thật, tên, ID hay tin nhắn vào báo cáo.
- Giữ phản hồi tên, đổi nhóm khi đang tra, kiểm tra liên kết ảnh kèm tin nguồn, giới hạn lượt đọc, chọn văn bản và thử lại bằng bàn phím.
