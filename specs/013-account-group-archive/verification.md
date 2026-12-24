# Spec 013 — Báo cáo triển khai và kiểm chứng

Ngày 15/12/2026. Trạng thái: **DONE_WITH_CONCERNS — code hoàn tất cục bộ, chưa kích hoạt production**. Hoàn tất T01–T07; T08 chờ duyệt deploy/cấu hình và nghiệm thu Telegram thật.

## Đã triển khai
- Dùng tài khoản MTProto đã xác thực để khám phá nhóm đã tham gia; không phụ thuộc bot membership. Không đọc DM/broadcast; allowlist và disabled list có hiệu lực ở discovery, live, history và download.
- Tách namespace theo account/group, full text và TL payload, phiên bản bất biến, bản hiện hành và tombstone. Source revisions có phân tích cục bộ và tham chiếu nguồn. Không nối archive với RAG hoặc external AI.
- History backfill và catch-up có checkpoint riêng; live high-water không làm bỏ sót khoảng offline. Thứ tự lượt đọc được lưu để tiếp tục giữa các chu kỳ có ngân sách. Chỉ tiến checkpoint sau durable writes.
- Media job độc lập với lịch sử, streaming chunk 256 KiB, file/byte/count/disk limits, đường dẫn `.bin` do hệ thống tạo, SHA-256, retry/backoff và sửa tệp bị mất/sai kích thước. Tệp dở `.part` được ghi lại từ đầu; không đánh dấu thành công.
- Single writer lock không tự xoá theo PID; loop tuần tự có thời gian mềm, luân phiên nhóm, run log, queue giới hạn và chỉ số thiếu hụt. Dừng archive khi authorization bị thu hồi.
- Bot opt-in qua `ACCOUNT_ARCHIVE_ENABLED`; runner `npm run archive` dành riêng cho thu thập. Headless không ghi transcript/RAG cũ khi chạy archive.
- Sửa headless observer thiếu `disabledGroupIds`, gắn guard cho `GroupMemoryDb`, chặn nhóm one-shot trước kết nối, thêm guards vào mọi API history/media và callback tải trì hoãn của observer cũ.

## Kiểm chứng
```text
npm test -- tests/account-archive.test.ts tests/account-archive-source.test.ts tests/disabled-groups.test.ts tests/v17-docker-sync-media.test.ts tests/canonical-sandbox.test.ts tests/permission-boundaries.test.ts
PASS: 73 tests / 6 files / 0 skipped (15.31s)

npm run typecheck
PASS

npm run build
PASS

Node import of compiled AccountArchiveService + MtprotoReadOnlyObserver
PASS; archive defaults disabled
```

28 test mới trực tiếp cho archive/source/config; 45 test hồi quy kiểm tra nhóm tắt, sync/media và sandbox/quyền. Các ca đáng chú ý: full text và replay/reorder, account/chat isolation, junction escape, writer contention, restart + tin live mới hơn khoảng offline, lỗi ghi không tiến cursor, corrupt checkpoint, tombstone đúng nhóm, flood wait qua restart, queue tràn có báo cáo, revoked session, luân phiên nhóm, cạn thời gian mềm, missing media repair, crashed partial file, protected media, failed/oversized media, byte cap và đổi policy giữa stream. Adapter fixtures kiểm tra discovery, outgoing/edit/delete và đóng stream khi huỷ.

Lượt đầu: 28/29 pass; một test queue ghi 512 lần lên filesystem vượt timeout 5s. Đã chuyển sink của riêng test queue sang mock có kiểm soát, giữ nguyên các integration test disk/recovery; không nới timeout hay bỏ test. Các lượt giữa 34 rồi 36 pass; **không cộng dồn** các lượt vào 73.

Không chạy full suite, không cài package, không migration, không sửa git history. Test mới không gửi tin Telegram và không đọc lịch sử nhóm thật. Build không thay container đang chạy.

## Rà soát phạm vi và ranh giới
Đã áp dụng checklist `review` cho diff Spec 013 so với workspace baseline, không coi toàn bộ dirty tree từ các đợt trước là thay đổi của đợt này. Kiểm tra source trực tiếp vì graph MCP không có trong phiên. Baseline 435 tệp; chạy `node specs/013-account-group-archive/verify-scope.mjs` để ghi [kết quả](scope-result.json). Chín tệp có sẵn được sửa cho wiring/config/docs; không xoá tệp baseline. Các file feature mới nằm trong config, storage, Telegram adapter, hai file test và Spec 013.

Các vấn đề đã sửa qua review: media dở để lại nhiều tệp UUID sau crash; vòng nhóm có thể bỏ qua nhóm chưa xử lý khi hết thời gian; thiếu phase persisted khi backfill bị ngắt; valid JSON checkpoint sai shape; lỗi normalize live bị mất dấu; thiếu dừng khi revoked auth; retry policy qua restart. Cập nhật docs để phân biệt thống kê cục bộ với hiểu media và cô lập logic với quyền OS.

## Trạng thái runtime đọc trực tiếp
Container `cuc-suc-bot`: `running`, `healthy`. Image vẫn là `sha256:e83ff97abd3881ecd00c9643fab6ec597a2520b5612452d39e6b2770fed9a87e`. Provider đang chọn `openai-compatible`. Không có `ACCOUNT_ARCHIVE_ENABLED` trong container. Danh sách disabled vẫn chứa `-1005900104310` (nhóm “AI khắp mọi nơi” đã được xác minh ở startup evidence trước đó). Không thay `.env`/`.env.docker`, restart hay deploy trong đợt này.

## Phần chưa nghiệm thu / giới hạn
- T08: triển khai image/config và nghiệm thu real Telegram, nhóm không có bot, media thật, restart/catch-up và exclusion. Build workspace hiện tại còn bao gồm Wave 14 chưa deploy trước đó; không xem đây là image chỉ chứa archive.
- Phân tích hiện tại là local text statistics/keywords/links/media descriptors. Chưa có OCR, transcription, hiểu video hoặc semantic LLM analysis; không tuyên bố “AI hiểu toàn bộ media”.
- Không bảo đảm khôi phục tin đã xoá/ẩn, edit/delete khi offline, media hết hạn/bị bảo vệ. Queue overload được ghi nhận nhưng các event mất không luôn phục hồi được. Không có kiểm thử live Telegram để xác nhận độ đầy đủ thực tế.
- Kho JSON/file tăng theo dung lượng dữ liệu; directory scan có bộ nhớ giới hạn nhưng phải duyệt file names để chọn batch. Cần theo dõi khi số lượng tệp lớn; chuyển DB/index chỉ sau thiết kế/duyệt riêng.
- SHA-256 hỗ trợ kiểm toán; vòng repair tự động kiểm tra tồn tại/kích thước, chưa rehash mọi file. Backup SQLite cũ không bao gồm đầy đủ archive. Không retention tự xoá, mã hoá at-rest hoặc antivirus.
- `.bot` bị chặn qua công cụ ứng dụng, không phải ranh giới OS với owner/CLI có quyền filesystem. Thay provider sang CLI đọc file phải đánh giá lại cách ly archive.

Đề xuất kích hoạt có thể duyệt tại [operations.md](operations.md): cùng MTProto connection, local-only analysis, giữ disabled group, tối đa 500 MiB/tệp, 512 MiB/chu kỳ, chừa 1 GiB dung lượng. AGENTS.md do người dùng cung cấp yêu cầu “Ask first: … deploy … production config”; đây là gate T08, không phải yêu cầu cài package hoặc mở lại quyền đọc nhóm bị tắt.
