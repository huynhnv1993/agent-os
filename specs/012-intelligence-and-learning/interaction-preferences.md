# Tương tác và admission của sở thích

Ngày 2026-12-15. T017 dùng lượt assessment và profile stores hiện hữu; không thêm model call, dependency hoặc persistence schema.

## Yêu cầu của lượt hiện tại

Assessment có thể trả gợi ý mode natural/explain/explore/critique/execute/support, độ dài adaptive/brief/detailed, profileUse advisory/ignore và evidenceRefs. Chỉ nhận refs current hoặc turn:N đã cung cấp. Ref giả bị bỏ; output legacy thiếu trường vẫn hoạt động theo yêu cầu gốc.

Prompt đặt thứ tự cho cách nói: yêu cầu hiện tại → sở thích explicit còn hiệu lực → profile suy đoán. Quyền công cụ và security invariants độc lập với thứ tự này. Nếu người dùng bác bỏ/rút hồ sơ và assessment trả ignore, inferred profile bị loại khỏi prompt của lượt đó. Gợi ý giao tiếp không được viết vào memory bằng đường này.

Phản biện cần bằng chứng/giả định/điều kiện đảo kết luận; khám phá cần khác cơ chế hoặc đánh đổi. Hỗ trợ tập trung vào nhu cầu thực tế, không chẩn đoán hay gán tính cách. Câu chào không bắt buộc phân tích. Brief vẫn giữ điều kiện làm đổi quyết định; detailed không có nghĩa lặp thông tin. Đây là hướng dẫn cho generation, chất lượng làm theo phải đo bằng model/human review ở T018/T031.

## Lưu sở thích lâu dài

Profiler chỉ cập nhật các trường communicationStyle được liệt kê trong styleUpdates cùng operation update/retract và exact sourceIds. ID phải thuộc tương tác mới của đúng người, nằm trong nguồn thực sự được đóng gói. Model được yêu cầu chỉ chọn phát biểu explicit có phạm vi lâu dài; lời bot đáp lại không là sự đồng ý của người dùng. Thiếu evidence hoặc output legacy thì giữ style cũ, hoặc neutral nếu chưa có.

Retraction đưa đúng field về neutral, giữ các field khác. Yêu cầu một lần không mặc nhiên đổi profile. Ghi vào shape communicationStyle cũ, không lưu thêm cột hoặc tự migration. Chưa chứng minh khả năng phân loại persistent/temporary/retract của model thật từ những fixtures này.

Các câu hỏi được đưa vào profiler nguyên khối, tối đa 4.000 ký tự mỗi record và 12.000 ký tự cho input blocks. Riêng style admission loại row ở mức 2.000 ký tự hoặc đã redacted: episodic store hiện cắt question tại 2.000 trước redaction, nên những row này không chứng minh rằng điều kiện cuối được giữ nguyên. Đây là fail-closed, có thể bỏ sót sở thích hợp lệ. Không khôi phục dữ liệu đã bị cắt trong quá khứ.

## Phần chưa được khép

- T021 còn phải xử lý correction/retraction qua summary, cache và các profile nguồn khác; không gọi current-turn suppression là xóa tất cả bản suy diễn cũ.
- Exact source ID chỉ chứng minh provenance, không chứng minh model diễn giải đúng ý người dùng. Cần positive controls và human review độc lập.
- T018/T030/T031 vẫn phải đo tiếng Việt không dấu, mỉa mai, khả năng lắng nghe và độ đa dạng trên corpus/holdout. Mock responses chỉ kiểm đường đi dữ liệu và giới hạn mutation.
- Dữ liệu profile khác như distilledKnowledge và behavioralProfile vẫn theo pipeline hiện hữu; không tuyên bố mọi nhánh học/profile đã qua gate T019/T017 mới.
