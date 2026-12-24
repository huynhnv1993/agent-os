# T024 — Mở lại bằng chứng hội thoại

Ngày 15/12/2026. Triển khai cục bộ; chưa nghiệm thu đầy đủ T024.

## Phạm vi

Mở rộng `search_history`, không thêm tool công khai. Truy vấn thông thường vẫn tìm hybrid/SQLite/transcript/Markdown. Khi có sender/time filter hoặc source reference, dùng transcript gốc có metadata phù hợp; không suy người gửi/thời gian từ summary. Scope chat/topic do executor cấp. Bản ghi thiếu topic không được dùng trong yêu cầu có topic.

Source reference của transcript gồm chat, ngày, số dòng và hash nội dung gốc. Append giữ reference hợp lệ; sửa/reorder dòng làm reference không còn khớp. Đây là định danh toàn vẹn, không phải token cấp quyền. Luôn kiểm tra scope, opt-out và áp dụng correction hiện tại khi mở lại.

Đợt 14 thêm optional metadata message/topic/reply/artifact/origin xuyên ingestion và reader tương thích `tgMsgId`. Mở nguồn trả anchor, rồi reply cha tối đa 6 cấp xuyên ngày trong cùng topic và các dòng liền kề có scope. Giữ byte/line cap, opt-out, correction, source hash; cycle/conflict/missing trả partial. Artifact refs chỉ là tham chiếu server tạo, chưa tự mở nội dung. Xem [đợt 14](code-wave14.md). Dữ liệu production chưa backfill.

## Ngân sách và giới hạn

Lọc ISO timestamp có timezone, inclusive; sender dùng user ID tường minh. Giới hạn 30 file, 2 MiB nội dung đã đọc, 10.000 dòng; file quá lớn theo SandboxFs bị bỏ và báo incomplete. Giới hạn serialized evidence 12 KiB mặc định, tối đa 24 KiB; bỏ cả unit nếu vượt, không cắt mất phủ định/đính chính ở cuối.

Search không có kết quả chỉ nói trong phạm vi đã đọc; không kết luận toàn nhóm không có dữ liệu. Reference sai scope, stale, opt-out hoặc không tìm thấy dùng cùng kết quả unavailable, không tiết lộ nội dung.

## Gate còn mở

T024 còn mở vì artifact-content resolution và runtime acceptance chưa hoàn tất; metadata/reply-chain đã được duyệt và có kiểm thử integration SQLite/JSONL synthetic cục bộ. T025 tiếp tục phụ trách lineage và sync coverage. Không dùng fixture metadata synthetic để tuyên bố dữ liệu production đã có metadata đó.
