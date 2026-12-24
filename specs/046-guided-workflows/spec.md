# Feature Specification: Quy trình theo mục tiêu

**Feature Directory**: `specs/046-guided-workflows`
**Status**: Đã duyệt triển khai từ bản minh họa 5 quy trình, 17/12/2026.

## User Scenarios & Testing
- P1. Chủ nhóm mở Quy trình và biết ngay tài khoản, nhóm, bản dữ liệu đã chọn, cách bot đang trả lời và lượt gần nhất. Phân biệt kho được quét với chỉ mục tìm kiếm. Không đưa số liệu minh họa lên trang thật.
- P1. Chọn Làm mới tìm kiếm, Bổ sung lịch sử, Chắt lọc kiến thức, Tra lại đường dẫn hoặc Đối chiếu quyết định. Xem mục đích, ví dụ, điều kiện, nơi nhận kết quả và chi phí trước khi dùng. Xem và thử ví dụ không thay đổi nhóm hoặc bản nháp.
- P1. Dùng mẫu tạo bản sửa cục bộ. Có thể thay đổi các bước và cấu hình trong Nâng cao. Cần mô phỏng thành công đúng bản lưu trước khi chọn bản để chạy hoặc bật trả lời trong nhóm. Chọn bản dữ liệu và chạy ngay là hai thao tác riêng.
- P1. Khi bật trả lời, chỉ câu tra cứu thuộc mục tiêu đã chọn đi qua quy trình riêng. Tin thường, tác vụ khác, media, phản hồi, tóm tắt theo số tin và câu chưa rõ tiếp tục được xử lý theo ngữ cảnh hiện có. Thử câu hỏi từ admin không phát tin Telegram.
- P2. Bảo toàn nội dung chưa lưu khi đổi màn, chọn mẫu khác, lỗi mạng hoặc làm mới lịch sử. Giao diện dùng được với bàn phím, màn hình 375, 768 và 1440 px và hai chế độ màu.

## Requirements
- FR01. Dùng lại cấu trúc phiên bản, quyền truy cập, bộ thực thi và giới hạn của Spec 027. Mỗi nhóm có một chính sách trả lời với nguồn rõ ràng. Mỗi cặp tài khoản và nhóm có một quy trình dữ liệu.
- FR02. Mẫu tạo định nghĩa sửa được. Số kết quả là số mục tìm thấy, không bảo đảm sự thật hay số chứng cứ độc lập. Phân biệt thiếu kết quả với lỗi đọc. Mô phỏng có ví dụ đủ, thiếu và lỗi không thể cấp quyền áp dụng.
- FR03. Đánh giá ý định bằng bước phân tích lượt hiện có. Không định tuyến bằng tên riêng, ID, từ khóa hay câu hỏi mẫu. Ghim phiên bản từ đầu lượt. Phân tích ý định không thể cấp quyền gọi công cụ hoặc thay đổi phạm vi.
- FR04. Cảnh báo khi chưa có chỉ mục, còn dở hoặc có dấu hiệu cũ. Chỉ đọc siêu dữ liệu giới hạn theo tài khoản. Không tự quét toàn bộ tin hoặc xếp lịch.
- NFR01. Giữ kiểm tra quyền, xác nhận giao tin, lịch sử không chứa câu hỏi hay bằng chứng thô, kiểm tra phiên bản và khả năng worker. Không tự bật mẫu hoặc thực hiện tác vụ thật khi cập nhật.

## Clarifications
- Mục tiêu của quy trình trả lời do chủ nhóm đặt và sửa được. Chỉ một bản áp dụng cho mỗi nhóm tại một thời điểm. Lượt thử trong admin dùng câu độc lập, không giả định có ngữ cảnh Telegram.
- Việc áp dụng bản dữ liệu không điều khiển bộ thu thập nền. Hoàn tác phiên bản chỉ có tác dụng trên lượt mới.

## Success Criteria
- Cả năm mẫu qua bộ kiểm tra và bộ chạy hiện tại. Kiểm chứng các nhánh, điều kiện phát hành, cách ly nhóm và đường đi mặc định bằng kiểm thử tự động. Kiểm tra các thao tác chính trên trình duyệt với kho cách ly.
