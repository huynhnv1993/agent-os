# Đợt 14 — D1/D2/D3 đã duyệt

Ngày 15/12/2026. Baseline 414 tệp trong `code-wave14-baseline.json`.

## Thiết kế và phạm vi

Context: provenance xuyên kho, receipts và metadata lịch sử chưa durable đầy đủ.
Goals: trace được nguồn/version, chặn lineage cũ và gửi lặp sau restart, đo development smoke.
Design: metadata JSONL optional; migration additive có version/transaction; kiểm lineage tại selection/use; reserve receipt trước publish; cursor media chỉ tiến khi batch đã xử lý đầy đủ. Baseline/current dùng cùng model, input, tool policy và budget; heldout đóng.
Trade-offs: pending/unknown ưu tiên tránh gửi trùng, cần đối soát thủ công; legacy provenance không tự suy ra. Không có distributed transaction giữa các SQLite; missing lineage fail closed.

## Kế hoạch thực hiện

- [x] D1: constitution và source review credentials.
- [x] D2: metadata ingestion/history, provenance/invalidation, durable receipt, sync coverage.
- [x] D3: 12 development families, tối đa 24 calls/10 phút; blind packet, chưa có human judgment.
- [x] Typecheck/build và scoped integration tests. Scope được kiểm bằng `verify-wave14.mjs`.

Không deploy, không migration/backfill production, không bật bot, không gửi Telegram.

## Kết quả đã xác minh

- **195/195 tests**, 17 file, 0 skip: [report cuối](code-wave14-tests-final.json). Typecheck và build PASS (session 33342, exit 0).
- Batch model thật: **24/24 câu trả lời**, **75.955 giây**, không retry, không side-effect tool. [Kế hoạch cố định](wave14-evaluation-plan.md), [summary](wave14-model-smoke/summary.json), [gói chấm mù](wave14-model-smoke/blind-review.md).
- Denominator vẫn **80 development families**: còn 68 family chưa chạy mỗi nhánh, 80 family chưa có judgment. `qualityGate=incomplete`. Không mở heldout. Usage/cost chưa được adapter xuất nên ghi `null`, không tính thành 0.
- p95 quan sát trong 12 mẫu: baseline 6.843 giây, current 6.732 giây. Không suy khác biệt có ý nghĩa thống kê hoặc khả năng production từ smoke.
- Hai lượt kiểm thử trước được giữ: 63/66 (contract audit/coverage cũ), 192/193 (một test ảnh mất 5.31 giây khi chạy nhiều worker). Sau sửa contract và chạy scope với `--maxWorkers=2`: 195/195, không tăng timeout test.

## D1 — Provider và credentials

Constitution cho phép CLI/API/bridge cấu hình tường minh, xác thực hợp lệ; model không chọn endpoint/cấp quyền. Source adapters nhận API key/token qua options từ config; `agy-provider` dùng subprocess, không đọc token IDE trong adapter. Đây là review source, không xác thực nguồn gốc mọi binary/account bên ngoài. Bridge vẫn cần kiểm chứng credentials/runtime trước release. Đã bỏ in token bridge tạm và nội dung lỗi HTTP provider khỏi log; không đổi key, endpoint hoặc production config.

## D2 — Persistence và các ranh giới sử dụng

JSONL thêm message/topic/reply/origin/artifact refs từ Bot API, MTProto live, sync, observe-only; vẫn đọc `tgMsgId`. Topic chỉ từ metadata Telegram; cross-peer reply không biến thành reply trong nhóm. History mở anchor có hash, rồi đi ngược tối đa 6 cấp trong cùng topic, qua tối đa 30 file/2 MiB/10.000 dòng; giữ correction/opt-out và output cap. Artifact refs là ID `telegram-media:chat:message`, không phải path model gửi vào.

`cognitive-provenance.ts` thêm migration v1 additive và links theo asset version, transaction theo DB. Promotion giữ tất cả nguồn khi merge; selection, direct use, freshness và promotion kiểm version/lifecycle xuyên lineage. Chu kỳ, thiếu nguồn hoặc provenance legacy đều chặn; giới hạn 32 cấp/128 nút. Source chat không được đưa vào asset DTO/prompt. Legacy/default vault chưa có provenance giữ unavailable, cần owner review; không auto backfill hay tự công nhận lại bản đã invalidated.

`delivery-receipts.ts` reserve operation trong SQLite trước send. Task ID gắn chat/topic/actor/incoming message/revision; receipt giữ attempt ID, lineage, outcome và message IDs. `send_messages` và `publish_media` dùng guard này, gồm pending consent và callback đã duyệt. Restart không gửi lại pending/unknown; receipt thiếu/callback/audit failure không được coi là gửi lại an toàn. Delivery không đồng nghĩa task hoàn tất. Thiếu incoming message ID thì fail closed.

Sync lưu coverage/range/reason và cursor theo filter. Failed/oversized download giữ cursor, partial có `hasMore=true`; tệp thiếu được tải lại và resume quay về scan giới hạn nếu phát hiện tệp mất phía trên cursor. Recent history không làm nhảy cursor của full sync. Append/import phải hoàn tất trước lưu checkpoint; không tuyên bố transaction xuyên JSONL/SQLite hoặc exactly-once Telegram.

## Phần chưa đủ nghiệm thu và bước tiếp theo

Tổng vẫn **22/33 task**, 11 task mở: T007, T018, T021, T022, T024, T025, T026, T030, T031, T032, T033. Đợt 14 khép implementation cục bộ của hợp đồng D1/D2 và chạy smoke D3; không tự khép các task rộng hơn:

1. Human blind review 12 cặp và review độc lập semantic/source families; sau đó quyết định batch tiếp theo bằng ngân sách mới. Chưa có căn cứ đổi model/fine-tune.
2. Independent learning/transfer và correction ngữ nghĩa ngoài cognitive lineage. Review legacy vault/nguồn trước khi cho dùng lại; không tự refresh dependency version.
3. Mở artifact refs thành nội dung/lineage đầy đủ và recovery cho các đường publish cũ ngoài `send_messages`/`publish_media`; UI/command đối soát receipt chưa có. Pending consent sau restart cần đối soát, không tự tiếp tục callback đã mất.
4. Production backup/migration/backfill, retention, credentials runtime, staging/Telegram acceptance và deploy cần bước duyệt riêng theo phạm vi đã thống nhất. Bot kiểm lại vẫn `created running=false`.

Kiểm phạm vi và hashes: [scope](code-wave14-scope.json). Không cài package, không commit/push, không thay dữ liệu production.
