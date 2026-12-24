# Kế hoạch Quy trình từ kho tin đến câu trả lời

## Tóm tắt và bối cảnh

Màn cũ hiển thị cùng lúc trạng thái, mẫu, sơ đồ rẽ nhánh và ví dụ giả lập. Câu hỏi thật nằm sau thao tác chọn mẫu hoặc trong trang RAG khác. `createWorkflowAdapters` giữ số mục và văn bản nhưng `runWorkflow` chỉ đưa tổng số vào dấu vết. Người dùng không nhìn thấy dữ liệu bị loại trước khi soạn câu trả lời.

## Dòng dữ liệu và giới hạn

1. Khi tài khoản có quyền đọc và kết nối, tin và media tích lũy trong kho tài khoản. Thời điểm quét, thay đổi thư mục và cập nhật chỉ mục có thể khác nhau. Tác vụ thủ công chỉ chạy sau khi chọn phiên bản và yêu cầu chạy.
2. `ArchiveRagIndex.search` tìm từ khóa trong văn bản, chú thích và nội dung chắt lọc, kiểm lại phiên bản nguồn. `ConsoleData.retrieval` tìm thêm trong chỉ mục của bot nếu được chọn, trộn theo thứ hạng, giới hạn số mục rồi cắt theo ngân sách ký tự. Có kết quả không có nghĩa đã xác minh hay đã phân tích tệp.
3. Telegram giữ một chính sách trả lời cho cả nhóm. `ai-query-pipeline` có thể chuẩn bị ngữ cảnh, tìm kiếm kết hợp và kinh nghiệm trước khi kiểm tra mục tiêu. `workflowRoute` chỉ đưa yêu cầu tra cứu phù hợp vào `prepareWorkflowAnswer`. Tin trả lời, ảnh và câu tóm tắt theo số tin có đường đi riêng. Chat trong quản trị có cơ chế lấy bằng chứng khác.
4. Với quy trình riêng, ngưỡng đếm số mục tìm được. Bước soạn đòi hỏi trích đoạn dùng được. Bước thông báo dùng nội dung đã cấu hình. Lỗi đọc dừng quy trình. Mô phỏng bỏ qua AI và gửi tin. Áp dụng vẫn cần biên nhận của đúng bản nháp và dịch vụ hỗ trợ.

## Kiểm tra nguyên tắc dự án

Giữ lớp phân quyền, giới hạn nguồn, xử lý dữ liệu nhạy cảm, kiểm tra phiên và Origin. Không thay DB, quyền gửi, mô hình hoặc worker. Chỉ trả trích đoạn trong phản hồi quản trị của lượt đọc.

## Cấu trúc và hợp đồng

- Giao diện `src/admin/web` mở ở bước Tìm nguồn. Mỗi điểm vào chỉ hiện công cụ tương ứng. Cấu hình nâng cao dùng cùng bản nháp. Trạng thái thay đổi theo nhóm và tài khoản, tác vụ làm mới không chiếm tiêu điểm.
- `POST /api/workflows` thêm thao tác chỉ đọc `inspect`, có kiểm tra nhóm, nguồn và câu hỏi. Dùng lại `ConsoleData.retrieval`. Gói trích đoạn đúng tại điểm cắt nội dung. `test` gửi kèm kết quả của mỗi bước tìm trong phản hồi riêng. Không tìm lại lần hai, không mở rộng quyền áp dụng.
- Tách lượt tìm độc lập, điều kiện mô phỏng và xác nhận cho nhóm. Hiển thị nguồn thiếu, giới hạn, lỗi và đề nghị thao tác thủ công. Chưa có bằng chứng thì không kết luận tin gốc đã mất.

## Kiểm chứng

Lần theo một câu có trong kho và một câu không có. Thay đổi nguồn, giới hạn và ngưỡng. Đối chiếu trích đoạn với văn bản đầu vào bước soạn, kiểm tra không gọi AI, ghi chứng nhận hoặc gửi tin ở thao tác tìm độc lập. Dùng Playwright với kho tạm, kiểm tra bố cục và thao tác của chủ nhóm. Chạy bộ kiểm thử liên quan theo README và Spec 046.
