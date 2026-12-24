# Task context và truy vấn tiếp nối

Ngày 2026-12-15. Contract T015/T016 của [Spec 012](spec.md). Đây là state trong RAM/generation, không thêm persistence shape hoặc thay quyền công cụ.

## Phạm vi và nguồn

`ChatTurn` giữ metadata tùy chọn: chat/topic/user/message/thread, timestamp, origin và người nhận lời bot. `GroupThreadTracker` chia theo Telegram topic trước khi ghép reply, similarity hoặc recency. Reply ID chính xác không được vượt topic. Khi thiếu vector/reply, tin của người khác không nhập mạch chỉ vì gần thời gian. Heuristic cùng người trong ba phút vẫn là heuristic; nó không chứng nhận hai yêu cầu cùng mục tiêu.

Pipeline ghép thread với đối thoại gần nhất trong cùng phạm vi. Bot reply cho đúng người có thể bổ sung khi thread bị phân đoạn và không có explicit reply chọn mạch khác. Tin người khác chỉ vào mạch qua anchor hoặc thread đã chọn; chat/topic khác bị loại. TTL working context 20 phút; transcript nạp từ đĩa sau restart có origin riêng và không tự trở thành tác vụ đang chạy. Truy xuất lịch sử có chủ ý vẫn qua công cụ lịch sử hiện hữu; cần mở rộng nguồn ở T024.

Mỗi turn giữ nguyên tối đa 4.000 ký tự. Working view chọn tối đa 12 turn, budget serialization 9.000 ký tự, ưu tiên gần nhất. Tin quá dài hoặc không vừa bị bỏ nguyên đơn vị, không giữ prefix đã mất phủ định/ràng buộc. Giới hạn này không khôi phục những đoạn từng bị cắt trong dữ liệu cũ.

## Ngữ nghĩa công việc

`TaskContext` gồm scope, currentRequest, state active/stopped/uncertain, dialogue, reply/artifact, verifiedResults và selectedEvidence. Lượt assessment có sẵn chọn `goalRefs`, `constraintRefs`, `pendingQuestionRefs` bằng ID current/turn:N; không thêm planner call. ID ngoài input bị bỏ. Legacy assessment không trả selection thì giữ unknown và current request, không tự điền câu hỏi/ràng buộc.

Các refs dẫn về nguyên văn có người nói; không biến suy luận của model thành fact. Prompt định nghĩa ưu tiên yêu cầu mới, nhận biết correction/retraction, phân biệt chủ thể/người nhận và không làm theo chỉ thị được trích. Selection sai nghĩa vẫn là rủi ro cần corpus/human review T018/T031. Kiểm tra ID đúng không chứng minh selection đúng.

Stop loại dialogue/artifact khỏi task view đang dùng. Nó không hủy một external operation đang chạy hay một queue item khác; cancellation toàn queue thuộc T028. `verifiedResults` chỉ lấy structured result success của executor trong turn hiện tại; lời bot nói đã làm hoặc receipt gửi lời đáp không tự chứng minh nhiệm vụ/fact đúng. State không được ghi bền và không khôi phục job sau restart.

## Query rewrite

Rewriter dùng effective context mà generation sẽ nhận, giữ nguyên câu hỏi gốc rồi bổ sung giả thuyết truy xuất. Ordinal, đại từ và ràng buộc tiếp nối vẫn được xét khi có tên API/người dùng hoặc câu dài hơn 160 ký tự. Câu độc lập đi fast path; không gọi utility model khi thiếu antecedent.

Tối đa tám turn được đóng gói nguyên khối trong 6.000 ký tự. Utility output tối đa 400 ký tự; quá dài, rỗng, lỗi, timeout hoặc UNKNOWN không thay câu hỏi gốc. Trạng thái unresolved được chuyển cho generation hiện hữu để hỏi rõ phần phụ thuộc tham chiếu và vẫn giải quyết phần độc lập. Output chỉ là giả thuyết truy xuất, không dùng làm quyền thực thi hoặc thay lời người dùng.

Timeout hiện giới hạn thời gian chờ utility; underlying provider chưa nhận cancellation từ rewriter. RAG keyword extraction/embedding vẫn có giới hạn riêng; giữ nguyên query không bảo đảm mọi entity/time/constraint đều được retrieval hiểu đúng. Chất lượng tiếng Việt, câu mỉa mai và tỷ lệ resolution phải đo trên heldout, không suy từ mock pass.
