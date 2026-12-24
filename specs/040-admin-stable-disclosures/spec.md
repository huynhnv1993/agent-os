# Feature Specification: Giữ vị trí khi mở và thu gọn

**Feature Directory** `specs/040-admin-stable-disclosures`
**Status** In progress

## User Scenarios & Testing
- P1. Khi quản trị viên bấm Thao tác nhóm, Nguồn hồ sơ hoặc Thao tác hàng loạt, lần bấm tiếp theo tại cùng vị trí phải đóng được mục vừa mở.
- P1. Khi dùng Enter hoặc phím cách, giữ tiêu điểm và cho biết trạng thái đóng mở. Không tự chạy tác vụ hoặc làm mất nội dung đang nhập.
- P2. Kiểm tra các hàng thành viên, tiến độ, tin nhắn, nguồn chat và danh mục khi đổi độ rộng.

## Requirements
- FR-001. Giữ nguyên vị trí, kích thước tiêu đề và trường nhập bên cạnh. Chỉ nội dung nằm sau phần mở rộng được dịch xuống.
- FR-002. Giữ điều khiển ở hàng riêng trên điện thoại và dùng hết chiều ngang cho phần chi tiết. Không để nút hoặc chữ đè lên bộ chọn nhóm.
- FR-003. Giữ thao tác bàn phím, trạng thái trợ năng, bộ lọc, nhóm đang chọn và điều kiện cập nhật tiến độ.
- NFR-001. Giữ nguyên phiên quản trị, API, dữ liệu, các quyền Telegram và cấu hình Docker. Chỉ thay tệp giao diện cho đợt sửa này.

## Clarification
Điểm neo là tiêu đề đang thao tác và ô nhập nằm cạnh nó. Các hàng sau được dồn lại khi nội dung đóng. Trình duyệt có thể giới hạn vị trí cuộn ở cuối tài liệu ngắn.

## Success Criteria
Đo tọa độ và kích thước khi đóng, mở và đóng lại trong Chrome từ 320 đến 1440 px. Chênh lệch tối đa 1 CSS px trong bố cục. Kiểm tra lại trên cổng đang phục vụ, 13 màn hình và các luồng tương tác đã có.
