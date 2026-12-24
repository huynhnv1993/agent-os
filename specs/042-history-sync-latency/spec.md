# Feature Specification: Độ trễ khi đồng bộ lịch sử nhóm

**Feature Directory** `specs/042-history-sync-latency`
**Status** Đã xác định phạm vi

## User Scenarios & Testing
- P1. Người dùng hỏi về lịch sử và bot gọi đồng bộ. Tin mới đủ điều kiện có thể tìm bằng văn bản ngay khi công cụ hoàn tất.
- P1. Chạy lại, đổi nhóm hoặc tiếp tục qua nhiều tháng vẫn cho kết quả đúng phạm vi, không lặp bản ghi đã xử lý.
- P2. Người vận hành xem riêng thời gian đọc Telegram và lưu cục bộ mà không cần đọc nội dung hội thoại.

## Requirements
- FR-001. Giữ nguyên lựa chọn công cụ, ngưỡng lọc, số lượng kết quả, trật tự, trích đoạn, phân trang và định dạng trả lời. Không rẽ nhánh theo người, nhóm, ngôn ngữ, URL hoặc câu hỏi cụ thể.
- FR-002. Gom ghi theo tháng trong từng lô hữu hạn. Bản ghi và chỉ mục tìm kiếm toàn văn cùng thành công hoặc cùng hoàn tác trong SQLite. Không xác nhận con trỏ nếu lưu thất bại.
- NFR-001. Bảo toàn phạm vi nhóm, opt-out, che dữ liệu nhạy cảm, nguồn JSONL và schema. Không gọi Telegram, AI hoặc ghi kho đang chạy trong bài đo.

## Clarification
Mục tiêu là giảm thời gian đồng bộ, giữ cách trả lời hiện có. Embedding vẫn là bước bổ trợ. Chỉ báo thời gian của các bước thực sự được đo.

## Success Criteria
- SC-001. Với một trang tin hợp lệ cùng tháng, giảm số lần ghi JSONL xuống một lần mỗi lô, tìm lại được bằng FTS và vẫn đọc được bản ghi sau khi khởi động lại.
- SC-002. Kiểm thử cả khi nhập nhiều tháng, đồng bộ lại, người dùng từ chối lưu, lỗi ghi và mô hình vector chậm. So sánh trên cùng bộ dữ liệu giả lập trước và sau.
