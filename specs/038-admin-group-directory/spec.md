# Feature Specification: Mở nhóm khi thống kê đang chạy

**Feature Directory**: `specs/038-admin-group-directory`
**Status**: In progress

## User Scenarios & Testing
- P1. Mở Tổng quan hoặc Dữ liệu nhóm. Khi thống kê chậm, vẫn tìm được nhóm theo tên không dấu hoặc ID, mở tin nhắn, chat, hồ sơ và media của đúng tài khoản.
- P1. Giữ nguyên nhóm, bộ lọc, vị trí nhập, nút đang chọn và nội dung đang soạn khi số liệu về muộn, đọc lỗi hoặc đổi trang.
- P2. Phân biệt dữ liệu bằng 0, dữ liệu đang tính, nhóm lỗi, không có kết quả và lỗi phiên. Cho thử lại đúng thao tác bị lỗi.

## Requirements
- FR-001. Danh sách quản trị dùng quy tắc nguồn, quyền truy cập, tên dự phòng và loại trùng kho bot của tổng quan. Không áp dụng giới hạn 100 phạm vi của chat.
- FR-002. Tách thống kê tin, media, chỉ mục và tiến độ khỏi danh sách. Ghép số liệu bằng khóa tài khoản và ID nhóm.
- FR-003. Giữ thứ tự và giới hạn thao tác hàng loạt trên máy chủ. Chỉ cho thao tác khi đã xác định được danh sách đích.
- FR-004. Chỉ xem tiến độ hàng loạt khi mở mục tương ứng. Đóng mục hoặc đổi trang sẽ dừng đọc tiến độ. Tác vụ đã xếp hàng vẫn chạy. Lỗi đọc tiến độ có nút thử lại riêng.
- FR-005. Mỗi lần đọc tiến độ dùng chung một lần đọc từng nhật ký. Giữ riêng dữ liệu của từng tài khoản, thứ tự, trạng thái và giới hạn 20 bản ghi mỗi nhóm.
- FR-006. Khi danh sách đích từ trang quản trị khác với danh sách máy chủ, yêu cầu làm mới trước khi xếp hàng. Hiển thị rõ phạm vi 100 nhóm đầu nếu vượt giới hạn.
- FR-007. Sau khi làm mới thất bại hoặc máy chủ từ chối phạm vi, giữ một thông báo kèm cách khôi phục. Thống kê cũ không được mở lại nút hàng loạt. Chỉ mở lại sau khi đọc thành công cả danh sách và thống kê khớp nhau.
- FR-008. Trong lúc theo dõi, giữ tiêu điểm, vị trí cuộn và các bước chi tiết của cùng yêu cầu. Phân biệt tài khoản ngay cả khi tên nhóm và mã nhóm trùng nhau. Nếu đọc tiến độ lỗi tạm thời, giữ kết quả lần trước có chú thích và cho thử lại.
- FR-009. Đọc tiến độ gọn qua `GET /api/bulk-status?compact=1` không phụ thuộc vào thống kê media. Kiểm tra lại danh sách đích hiện tại trước khi xếp hàng kể cả khi thống kê còn trong bộ nhớ đệm.
- FR-010. Khi thiếu nhóm trong danh sách hoặc tiến độ, chỉ hiện một cảnh báo kèm nút làm mới. Giữ khóa hàng loạt qua các phản hồi cũ. Phiên hết hạn đưa người dùng tới thao tác tải lại trang. Không hiển thị biên nhận cũ như kết quả mới.
- FR-011. Tiến độ từng nhóm cần giữ các bước đã mở qua lần cập nhật và lỗi kết nối tạm thời, cho đọc lại riêng và hủy lượt đọc khi đổi phạm vi. Không thử gửi lại tác vụ.
- NFR-001. Giữ nguyên phiên, lưu trữ, điều kiện xuất bản Telegram, cấu hình và phụ thuộc. Giới hạn số tệp đọc đồng thời và số tệp xử lý mỗi nhóm.

## Clarification
Danh sách cho chủ sở hữu có thể gồm nhóm không dùng được trong Chat. Giữ nguyên bộ chọn Chat riêng. Trang Tiến độ chờ số liệu đúng nhóm. Không tự gửi bất kỳ tin nào.

## Success Criteria
- Giữ phản hồi tổng quan trong Chrome, vẫn lọc và mở đúng nhóm. Chuyển trang và đổi phạm vi an toàn khi phản hồi đến sai thứ tự.
- Kiểm tra danh sách không quét tin, media hay chỉ mục. Kiểm tra giới hạn, lỗi, phân quyền và tính tương đương của thống kê.
- Kiểm tra khi trùng ID giữa các tài khoản, chuyển trang khi đang đọc nhật ký, lỗi một phần, quay lại bộ lọc và thay đổi nhóm trước khi gửi yêu cầu hàng loạt.
- Đo riêng thời gian từ chối phạm vi sai khi chưa có thống kê. Từ chối trước khi đọc media nếu đã phát hiện sai đích. Đối chiếu lại ngay trước khi ghi nếu đã phải đợi thống kê.
- Kiểm tra lại 13 màn hình ở 375, 768, 1024 và 1440 px. Ghi riêng kết quả mô phỏng, bản Docker thử nghiệm và dịch vụ đang chạy.
