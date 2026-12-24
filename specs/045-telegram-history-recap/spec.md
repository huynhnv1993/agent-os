# Feature Specification — Tóm tắt những tin nhắn gần nhất trong nhóm

**Feature Directory** `specs/045-telegram-history-recap`
**Status** Đã triển khai và kiểm tra trả lời Telegram ngày 17/12/2026

## User Scenarios & Testing
- P1. Người dùng nêu số tin cần tổng hợp hoặc trả lời trực tiếp yêu cầu của một thành viên khác. Dùng mốc tin yêu cầu gốc, bỏ tin hỏi và mọi trả lời sau mốc đó.
- P1. Nếu không đủ nguồn, nêu số tin thực sự đưa vào bản tóm tắt. Không gửi lệnh nội bộ, lời nhắc hay dữ liệu nguồn thô ra nhóm.
- P2. Tìm kiếm theo chủ đề vẫn dùng tìm kiếm từ khóa. Không suy số tin từ mã, chi phí, ngày tháng hay một câu đã bị bác bỏ.

## Requirements
- FR-1. Dùng đánh giá ngữ nghĩa có sẵn, kiểm tra số lượng và tham chiếu trên văn bản được phép. Không gắn luồng xử lý với tên, nhóm, ngôn ngữ hay số tin cố định.
- FR-2. Đọc bản ghi theo mã Telegram duy nhất, đúng nhóm và chủ đề. Giữ thứ tự, chính sách riêng tư, bộ lọc hiệu chỉnh và giới hạn dữ liệu. Không đồng bộ hay ghi lại lịch sử khi tóm tắt.
- NFR-1. Chỉ tổng hợp văn bản từ bằng chứng đã chọn, tắt quyền hành động và loại nội dung điều khiển. Kiểm thử tự động dùng Telegram và AI giả lập. Việc gửi thật cần yêu cầu rõ ràng của chủ máy.

## Clarification
Mốc là tin chứa yêu cầu được người hỏi tiếp nối. Nếu chính người hỏi đưa ra một yêu cầu mới thì dùng tin hiện tại. Độ phủ chỉ mô tả dữ liệu cục bộ. Không khẳng định đã truy vấn trực tiếp Telegram.

## Success Criteria
Tái hiện lỗi bộ phân tích trên bản cũ. Kiểm thử đầu cuối với nhiều số lượng và mốc, chủ đề diễn đàn, dữ liệu thiếu, bản trùng, opt-out, lỗi mô hình và yêu cầu dừng. Chạy typecheck, build, kiểm thử hồi quy.
