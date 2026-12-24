# Đợt 13 — Context còn hiệu lực và kết nối nguồn đã duyệt

Ngày 15/12/2026. Tiếp tục theo yêu cầu triển khai các task còn lại. Giữ bot dừng, bảo toàn working tree và dữ liệu thật.

## Thiết kế trước triển khai

- T029: dùng HTTP/HTTPS của Node hiện có, truyền đúng tập địa chỉ DNS đã kiểm tra vào socket lookup cho từng redirect. Giữ hostname gốc cho Host/TLS, một deadline và giới hạn byte sau giải nén. Không thêm dependency, không tắt xác minh chứng thư. Kiểm bằng transport giả; không probe mục tiêu ngoài.
- T021: giữ snapshot ID/version của bài học đưa vào context. Kiểm lại sau generation, sau authorization và trước delivery; nếu stale thì dừng sử dụng draft/actions và báo lượt chưa hoàn tất. Không tự chạy lại side effect đã xảy ra, không gán feedback/learning credit cho draft bị loại.
- Đánh đổi: dùng transport riêng cần giữ HTTP status, redirects, streaming cleanup, compression và TLS behavior. Khi tri thức thay đổi giữa lượt, ưu tiên bỏ draft thay vì trả kết luận dựa bản cũ; chưa giải quyết propagation bản sao vault hoặc semantic paraphrase.
- Không đổi persistence hoặc provider policy. T007/T024/T025 và phần global provenance của T021 cần hợp đồng riêng; không tick vì chỉ đã thiết kế.

## Phạm vi kiểm chứng

Transport fixtures: pinned lookup, đổi DNS giữa validation/connection, redirect, IP literal, family, TLS hostname, compressed byte cap, timeout/error/cancel và credentials. Pipeline fixtures: asset đổi trong generation/authorization, final-only draft, no-tools path, unchanged positive control; không execute draft bị invalidated và không học từ nó.

[Snapshot trước sửa](code-wave13-baseline.json).

## Kết quả triển khai và kiểm chứng

**22/33 task hoàn tất cục bộ, 11 task mở.** Đóng T029; T021/T026 chỉ hoàn tất các phần dưới đây, tiếp tục mở theo acceptance contract.

- **234/234 tests, 18 file, 0 skip**, 24,09 giây: [kết quả cuối](code-wave13-tests.json). Typecheck/build đạt, exit code 0. Không cộng các lượt focused hoặc lượt chạy lại.
- T029: DNS validation và native HTTP/HTTPS transport dùng cùng địa chỉ theo từng hop; không reuse agent/pool. Host/TLS hostname giữ nguyên, không tắt certificate verification. HTTP status/recovery, IPv6, redirect cleanup, gzip/deflate/br, decoded byte cap, timeout và connection errors có fixture. Cross-origin redirect bỏ authorization/cookie/proxy-authorization; không chấp nhận URL có credentials hoặc Host override.
- T021: snapshot thuộc từng turn, không lấy feedback tracker làm freshness token. Kiểm trước/sau generation, sau authorization và trước final delivery; stale draft không chạy tool mới hoặc cấp compiler/utilization credit. Automatic image action/note cũng cần validationPassed. Giữ positive control và một terminal failure record.
- T026: source accounting tích lũy qua các tool round, chỉ nhận fetched document có cùng chat và success result tương ứng. Gom cùng URL hoặc cùng excerpt chuẩn hóa NFC/whitespace, kể cả liên kết bắc cầu; giữ query parameters và báo differingExcerpts. Tối đa 24 entries/4 KiB URL; phần bỏ có số lượng rõ. Search snippets/failed pages không thành fetched evidence. JSON nằm trong tool-data boundary, không cấp quyền hoặc coi URL là instruction.
- Handler fetch_url dùng thời gian còn lại của turn cho request đầu tiên; deadline đã hết không mở transport hoặc ingest.
- Lượt tích hợp đầu [233/234](code-wave13-tests-initial.json) phát hiện fixture meme còn mock fetch cũ. Đã tách API mock và pinned-download mock, thêm DNS fixture cùng domain .test; 6/6 test riêng đạt rồi chạy lại 234/234. Lượt đầu không được dùng làm bằng chứng cô lập mạng. Stderr proxy circuit-breaker trong E2E là fault injection dự kiến.
- [Scope/hash/links](code-wave13-scope.json) đối chiếu snapshot 394 file. Sáu file runtime liên quan (bốn sửa, hai mới), sáu test files (bốn sửa, hai mới). Bot được kiểm read-only; kết quả lưu trong scope artifact.

## Giới hạn và phần tiếp theo

Native request được thay bằng controlled transport fixtures; kiểm cấu hình TLS/hostname, không có real TLS handshake/provider acceptance. Transport mới dùng HTTP/1.1, kết nối trực tiếp theo địa chỉ duyệt, không HTTP/2 hoặc connection pooling; cần smoke vận hành trước release. Tập IP bị chặn giữ theo policy hiện có, không tuyên bố bao phủ mọi topology mạng/proxy đặc thù.

T021 chưa xử lý semantic paraphrase, toàn bộ factual context, source origin/version của bản sao vault hoặc thu hồi output/tool đã bắt đầu gửi. T026 chưa chứng minh nguồn độc lập, phát hiện mọi bản sao paraphrase hoặc giải quyết xung đột claim/period; metadata unverified không được trình bày thành đã xác nhận. Không có model/human/transfer score mới.

[Đề xuất cần chốt](pending-decisions.md) đã làm cụ thể D1 provider policy, D2 additive metadata/provenance/receipt và D3 bounded development model run. Các task mở: T007, T018, T021, T022, T024, T025, T026, T030, T031, T032, T033. Không tự đổi schema/constitution, cài package, migration, Git history, bật bot hoặc deploy. Script prerequisite của Spec Kit không có trong checkout; đọc trực tiếp Spec 012 và config thay thế. Không có extension hooks/checklists cho feature này.
