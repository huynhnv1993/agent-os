# Đợt 12 — Quyền ghi và tính nhất quán của kho tri thức

Ngày 15/12/2026, Asia/Bangkok. Đã triển khai ba bước đầu của [kế hoạch phần còn lại](remaining-plan.md) theo yêu cầu “lập kế hoạch và triển khai luôn”. **21/33 task hoàn tất cục bộ; 12 task mở.** Đóng T004/T006; T007/T021 chỉ tiến thêm phần được mô tả dưới đây. Bot tiếp tục dừng.

## Thiết kế và thay đổi

Mục tiêu là giữ dữ liệu học đúng quyền, đúng nguồn và đúng phiên bản. Dùng executor, registry và SQLite hiện có; không thêm lớp lưu trữ, dependency hoặc migration.

| Phạm vi | Thay đổi | Bằng chứng |
|---|---|---|
| `action-policy`, `action-schema`, `action-authorization`, `action-executor` | `delete_rule` dành cho admin/owner, yêu cầu intent hiện tại cho đúng action; member không thấy trong discovery. Executor kiểm lại kể cả direct call; xóa global chỉ owner. Kết quả phân biệt denied, success và partial khi không có rule khớp | `permission-boundaries.test.ts`: catalog/discovery, scoped/direct, exact action, admin/owner positive controls, global scope và audit |
| `analytics-actions`, `action-schema` | Gate chung cho ingest và evaluate có actualMetrics; shared manual write chỉ owner, bắt buộc URL nguồn cho số liệu mới. `evaluate_predictions.sourceUrl` là trường tùy chọn của action, bắt buộc tại shared write gate. Private giữ quyền hiện hành | Matrix ba role × hai scope × hai action; direct handler và discovery → executor → handler, SQLite tạm; kiểm dữ liệu và prediction không thay đổi khi bị từ chối |
| Collector | Actor lấy từ plugin registry của server; action không được truyền trust flag. Đối chiếu plugin identity, manifest version/scope/owner sau async fetch và trước write; yêu cầu URL HTTP(S) không chứa credentials | Collector fetch/backfill được chấp nhận khi hợp lệ; source thiếu, manifest hoặc plugin đổi trong lúc chờ bị từ chối |
| `cognitive-asset-store` | Sau khi embedding hoàn tất, đọc lại asset; bỏ vectors nếu mất asset, đổi version hoặc lifecycle extinct/mutated. Không promote asset retired vào Global Vault | `cognitive-write-boundaries.test.ts`: stale group/vault writes, lưu đủ ba vectors cho version hợp lệ, chặn retired promotion và giữ parent link cho promotion hợp lệ |

Gate dữ liệu nằm tại write boundary để gọi handler trực tiếp cũng phải kiểm quyền. Với thao tác đọc/chấm bằng observation shared đã lưu, member vẫn sử dụng được. URL hợp lệ chỉ chứng minh có định danh nguồn đúng định dạng, không chứng minh nội dung là sự thật. Lỗi quyền có audit và observation denied; lỗi validation tiếp tục theo đường xử lý lỗi hiện có.

## Kiểm chứng

- **214/214 tests đạt, 16 file, 0 skip**, 33,29 giây: [JSON kết quả](code-wave12-tests.json). Hai file regression mới có tổng 39 tests và đã nằm trong 214; không cộng với các lượt trước.
- **Typecheck và build đạt**, exit code 0. Chạy lại sau thay đổi source cuối.
- Real temporary SQLite/files; provider/actor/collector dùng fixture. Stderr của fault-injection proxy circuit-breaker là đầu ra lỗi dự kiến trong suite E2E đã pass.
- [Snapshot 290 file trước sửa](code-wave12-baseline.json), [đối chiếu phạm vi](code-wave12-scope.json). Phạm vi runtime gồm đúng sáu file; giữ các sửa có sẵn ngoài phạm vi. Kiểm links và whitespace riêng.
- Review tập trung write boundary, conditional side effects và stale-after-await trên source hiện hành; graph MCP không có sẵn. Không phải review độc lập toàn repository hoặc bằng chứng production.

```powershell
npm test -- tests/permission-boundaries.test.ts tests/cognitive-write-boundaries.test.ts tests/action-authorization.test.ts tests/analytics-evidence.test.ts tests/v12-analytics-and-reflection.test.ts tests/v14-dynamic-domain-and-causal.test.ts tests/v13-cognitive-os.test.ts tests/v15-living-cognitive-graph.test.ts tests/v17-autonomous-action-rag.test.ts tests/learning-transfer.test.ts tests/knowledge-correction.test.ts tests/learning-admission.test.ts tests/cognitive-use-contract.test.ts tests/e2e-ai-pipeline.test.ts tests/disabled-groups.test.ts tests/agent-v2.test.ts --maxWorkers=2 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/code-wave12-tests.json
npm run typecheck
npm run build
```

## Còn mở và điều kiện tiếp tục

- **T007:** ma trận quyền và collector identity đã có; còn quyết định constitution official-CLI-only so với API/bridge hiện hành và chính sách promotion dựa trên transfer. Chưa sửa constitution.
- **T021/T024/T025:** semantic retraction, invalidation của generation đang chạy, propagation đến bản sao vault có sẵn, metadata reply/topic/artifact và receipt/restart cần contract persistence, migration/rollback được duyệt trước khi thay dữ liệu thật.
- **T026/T029:** source-level dedupe/conflict và DNS-to-connection pinning chưa triển khai trong đợt này. Không suy URL validation thành source independence hoặc transport protection hoàn chỉnh.
- **T018/T022/T030–T033:** còn review corpus/family, so sánh model mù, learning transfer độc lập, quyết định model và nghiệm thu phát hành. Chưa có model/human evaluation hoặc tương tác Telegram thật cho bản sửa này.
- Collector backfill chưa có transaction bao toàn batch; nếu một record sau bị từ chối, các record hợp lệ trước đó có thể đã ghi. Chưa tuyên bố atomic batch hay propagation giữa các store.

Không cài package, chạy full suite, migration, đổi production config, commit/push hoặc deploy. Các mốc test cũ giữ nguyên như lịch sử; tiến độ code không thay thế nghiệm thu chất lượng intelligence.
