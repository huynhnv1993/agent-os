# Verification and status: intelligence upgrade

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](code-wave14.md).

## Đợt 13 — Context freshness, source accounting và DNS pinning

**22/33 task hoàn tất cục bộ; 11 task mở.** T029 được đóng; T021/T026 tiến thêm phần trong [báo cáo đợt 13](code-wave13.md). [Quyết định còn cần chốt](pending-decisions.md) cho provider/persistence/model evaluation.

- **234/234 scoped tests, 18 file, 0 skip**, 24,09 giây: [JSON cuối](code-wave13-tests.json). Typecheck/build PASS, exit code 0.
- Snapshot cognitive được kiểm lại trước/sau generation, sau authorization và trước delivery. Stale draft không cấp learning credit; source accounting không đếm URL sao chép như xác nhận độc lập.
- HTTP/HTTPS socket lookup nhận tập DNS đã duyệt của từng hop; giữ hostname/TLS, redirect/byte/deadline semantics và giải nén có cap. Controlled fixtures, không real TLS/model acceptance.
- [Lượt đầu](code-wave13-tests-initial.json) 233/234 do fixture meme còn mock transport cũ; đã sửa fixture và kiểm lại. [Scope/links/hash](code-wave13-scope.json) so với [394 file trước sửa](code-wave13-baseline.json). Bot vẫn dừng. Không schema, package, production config, migration, Git mutation hoặc deploy.
- Các task T007/T018/T021–T022/T024–T026/T030–T033 còn mở. Các đợt dưới là lịch sử; không dùng unit/integration pass để kết luận toàn bộ trí tuệ hoặc học chuyển giao đã đạt.

## Đợt 12 — Quyền ghi và phiên bản tri thức

**21/33 task hoàn tất cục bộ, 12 task mở.** Đóng T004/T006. [Báo cáo chi tiết](code-wave12.md) và [kế hoạch tiếp nối](remaining-plan.md) ghi ma trận quyền, source contract và giới hạn T007/T021.

- **214/214 scoped tests, 16 file, 0 skip**, 33,29 giây: [kết quả](code-wave12-tests.json). Hai file regression mới gồm 39 tests, đã nằm trong tổng 214. Lượt focused 70/70 là lượt trước khi bổ sung hai executor cases; không cộng các lượt.
- **Typecheck/build PASS**, exit code 0 trên source cuối. [Snapshot 290 file](code-wave12-baseline.json), [scope/links/whitespace](code-wave12-scope.json). Sáu file runtime thay đổi; package/config/constitution/corpus và các sửa khác được bảo toàn.
- T004: discovery/metadata và executor kiểm role, exact intent, group/global scope. T006: shared manual writes chỉ owner có nguồn; collector phải khớp registry/manifest sau async work. T021 thêm version/lifecycle guard tại embedding save và retired promotion.
- Bot kiểm read-only: `created running=false`. Chưa deploy, migration, Git mutation, full suite hoặc model/human/Telegram acceptance. T007, T018, T021–T022, T024–T026, T029–T033 còn mở. Các đợt dưới đây là lịch sử.


## Đợt 11 — Correctness của path, analytics và downloader

**19/33 task hoàn tất cục bộ, 14 task mở.** T005 hoàn tất; T006/T026/T029 chỉ tiến thêm các phần mô tả trong [báo cáo đợt 11](code-wave11.md). Các mốc bên dưới là lịch sử.

- **105/105 scoped tests, 12 file, 0 skip**, 14,68 giây: [kết quả cuối](code-wave11-tests.json). Chạy sau khi sửa code theo yêu cầu; Windows case/junction thật, SQLite tạm thật, network/provider giả. Ba file regression mới gồm 46 tests đã nằm trong tổng 105.
- Cùng quyết định canonical containment cho guard read/list/write/media; listing công khai bỏ alias vào `.bot`. Trusted internal storage và exception có chủ đích giữ nguyên.
- Upsert thay metrics/source cùng nhau trong registry và legacy DB. Chấm ledger lọc entity trước LIMIT; validate collector/date/numeric types, loại unvalidated khỏi series, loại tương lai khỏi backtest và không đếm trùng ngày backfill.
- Safe fetch dùng một deadline từ DNS qua redirect đến body, thu hồi body lỗi/vượt cap và chuẩn hóa IPv6. DNS-to-connection pinning còn mở; không có network exploitation probe.
- Lượt đầu 34/35 có lỗi gọi sai API trong test mới; đã sửa. Lượt 97/97 có background scheduler log do fixture teardown sớm; sửa test chờ trạng thái được lưu. Lượt cuối 105/105 không còn log đó. Không cộng các lượt test với nhau.
- Lệnh: `npm test -- tests/canonical-sandbox.test.ts tests/analytics-evidence.test.ts tests/safe-fetch.test.ts tests/sandbox-fs.test.ts tests/agent-v2.test.ts tests/v11-wave1-hardening.test.ts tests/v12-analytics-and-reflection.test.ts tests/v14-dynamic-domain-and-causal.test.ts tests/web-source-recovery.test.ts tests/item-statistics.test.ts tests/media-retrieval.test.ts tests/disabled-groups.test.ts --maxWorkers=2 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/code-wave11-tests.json`; `npm run typecheck`; `npm run build`.
- **Typecheck và build PASS** trên source cuối. [Snapshot 282 file trước sửa](code-wave11-baseline.json); [đối chiếu phạm vi và links](code-wave11-scope.json): 18 file có sẵn thay đổi đúng allowlist (8 runtime, 1 test, 9 tài liệu), thêm 3 file regression; 167 local links hợp lệ. Git whitespace check đạt. Không dùng toàn bộ dirty diff làm bằng chứng riêng của đợt này. Không thay package/config/constitution/corpus, DB schema, authorization hoặc runtime production.
- Bot kiểm read-only: `created running=false`. Chưa full suite, model/human evaluation, migration, Git mutation hay deploy.

## Đợt 10 — Ngăn tái sử dụng bài học đã sửa/thu hồi

**Vẫn 18/33 task hoàn tất, 15 task mở.** T021/T022 tiến thêm phần correctness; [thiết kế, kết quả và giới hạn](learning-transfer.md). Bot vẫn dừng, chưa deploy.

- Tái hiện bằng SQLite và handler thật: [10/12 regression mới thất bại trước sửa](learning-transfer-before.json), hai positive controls đạt. Direct ID của tài sản extinct/mutated vẫn chạy CPU và trả success; async RAG selection giữ snapshot cũ; credit theo ID bị gán sang version mới.
- Chỉ sửa runtime trong `src/ai/cognitive-rag.ts` và `src/telegram/actions/cognitive-actions.ts`. Kiểm lifecycle/version sau async selection và trước use/feedback; hết TTL thì bỏ delayed receipt; handler không vận dụng tài sản retired. Role authorization, schema/persistence, provider/config và shared promotion không đổi.
- [37/37 scoped tests](learning-transfer-tests.json) đạt. Bộ hồi quy cuối [119/119 tests, 8 file](learning-wave10-tests.json), không skip, 81,15 giây; có giao nhau nên không cộng hai bộ. Typecheck và build PASS. Chưa chạy full suite.
- [Ablation ba nhánh](learning-transfer-replay.json): memory off giữ 0/3 đối chứng hữu ích, chặn 6/6 bản cũ; trước sửa giữ 3/3 nhưng chặn 0/6; sau sửa giữ 3/3 và chặn 6/6. Hai admission controls failed/unknown cùng scope control đạt ở nhánh có memory. Memory off không chạy admission nên mẫu số 0, không gọi false-admission rate bằng 0.
- Replay có **một support family synthetic, 12 component cases mỗi nhánh**, không phải independent transfer/human evidence. Baseline chụp source của hai module, các dependency dùng cùng build; hash và giới hạn nằm trong report. Không đụng corpus 80/40 đã khóa ở đợt 9.
- Lệnh: `npm test -- tests/learning-transfer.test.ts tests/cognitive-use-contract.test.ts tests/learning-admission.test.ts tests/knowledge-correction.test.ts tests/v13-cognitive-os.test.ts tests/v15-living-cognitive-graph.test.ts tests/v17-autonomous-action-rag.test.ts tests/e2e-ai-pipeline.test.ts --maxWorkers=1 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/learning-wave10-tests.json`; `npm run typecheck`; `npm run build`; `node specs/012-intelligence-and-learning/replay-learning-transfer.mjs`.
- [Scope/hash/docs](change-scope-wave10-check.json) đối chiếu [snapshot trước đợt 10](learning-wave10-baseline.json). Không install, network/model, Telegram, migration, đổi config, commit/push hoặc deploy. T021/T022 vẫn mở theo giới hạn trong contract; không dùng kết quả component làm bằng chứng đạt SC-005.

## Đợt 9 — Bộ dữ liệu và công cụ đo intelligence

**Vẫn 18/33 task hoàn tất, 15 task mở.** T030/T018/T031 có thêm công cụ và dữ liệu, chưa tick các quality gate. [Thiết kế và cách chạy](evaluation-tooling.md).

- Tạo phiên bản `012-synthetic-v1`: **80 development + 40 reserved**, giữ 12 starter trong development. Input/rubric tách file, source snapshots và SHA-256 khóa tại [manifest](corpus/manifest.json). [Audit](corpus/audit.json) xác nhận 24 contextual reserved, loại một future summary khi export, không có exact/source conflict hoặc lexical near-duplicate ở ngưỡng đã khai báo. Semantic independence của family/source chưa được review độc lập; reserved set do người triển khai đã xem khi biên soạn.
- Thêm module offline `src/evaluation/intelligence-{corpus,dataset,review}.ts` và CLI `src/scripts/eval-intelligence.ts`: audit/export, import run theo cùng điều kiện, tạo A/B packet và mapping riêng, rubric 0–2, tổng hợp theo family với Wilson 95%, failure/missing/unknown telemetry. Không dùng judge tự động hoặc chấm bằng match chuỗi expected.
- [Scoped verification](evaluation-tooling-tests.json): **14/14 test, 1 file, không skip**, bản cuối 1,37 giây. [CLI verification](evaluation-cli-verification.json): **6/6 kiểm tra**, mock answers/judgments, không có model/human result. Build và typecheck cuối PASS. Lần freeze đầu khởi chạy trước build hoàn tất đã báo thiếu module dist; không tạo dữ liệu, chạy lại sau build thành công mới freeze.
- Lệnh: `npm test -- tests/intelligence-evaluation.test.ts --maxWorkers=1 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/evaluation-tooling-tests.json`; `npm run typecheck`; `npm run build`; `node dist/scripts/eval-intelligence.js audit specs/012-intelligence-and-learning/corpus`; `node specs/012-intelligence-and-learning/verify-evaluation-tooling.mjs`.
- Không chạy full suite, provider/model, Telegram, migration, install, đổi auth/config, deploy hoặc git history. Bot được đọc lại ở trạng thái `Created`, không chạy; disabled-group config vẫn chứa mục đã yêu cầu. Đợt này không sửa cấu hình đó.
- [Kiểm scope và docs](change-scope-wave9-check.json) đối chiếu [snapshot trước đợt 9](evaluation-wave9-baseline.json); không quy các diff cũ trong working tree cho đợt này. Corpus/model export và mock CLI artifacts tạm được tách khỏi bot stores; không ingest nhãn vào memory của bot.

**Còn cần:** review independent families/source lineage và dataset limitations (T030), đầu ra provider có ngân sách + blind human review (T018/T031), thí nghiệm transfer với memory off/current/proposed (T022), các gate quyền/persistence/release trong backlog. Không suy intelligence từ 14 test hoặc 6 kiểm tra CLI.

## Đợt 8 — T028: timing từ đầu lượt và thiết kế queue/deadline

**18/33 task hoàn tất cục bộ; còn 15 task mở.** T028 có instrumentation và thiết kế remaining-time propagation, bounded queue/cancellation; xem [turn budget](turn-budget.md). Policy queue/deadline mới chưa được bật hoặc triển khai; task này không chứng minh SC-006 đã đạt.

- Clock đơn điệu bắt đầu khi handler có chat/user; phase queue và prefetch/retrieval/assessment/generation/authorization/tools/validation/delivery/finalize đo cả lỗi. Assessment lồng trong retrieval không double-count. Một snapshot timing cùng một terminal metric; thời gian đến terminal có cả awaited post-delivery work.
- Metrics mới dùng cửa sổ 100 mẫu process-local, có p50/p95, failure count và mẫu số theo phase; missing phase là thiếu dữ liệu. Không thêm dữ liệu vào metrics snapshot trên đĩa. Coordinator đo wait/pending admission riêng, kể cả cancelled acquisition; lease/RAM policy không đổi.
- [Scoped tests](timing-tests.json): **66/66 PASS, 5 file, 19.82 giây, không skip**. Bao gồm 46 E2E pipeline tests, 8 coordinator, 5 timing, 5 agent-v2 và 2 watchdog. New fixtures kiểm tổng 790ms gồm queue 500ms bằng clock giả; đây là kiểm chứng attribution, không phải latency model/Telegram thật. Typecheck và build PASS sau source cuối.
- Lệnh: `npm test -- tests/turn-timing.test.ts tests/e2e-ai-pipeline.test.ts tests/local-ml-coordinator.test.ts tests/agent-v2.test.ts tests/process-watchdog.test.ts --maxWorkers=1 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/timing-tests.json`; `npm run typecheck`; `npm run build`.
- [Scope/hash/docs](change-scope-wave8-check.json): `node specs/012-intelligence-and-learning/verify-history-evidence.mjs --timings`. Không chạy full suite, provider/network, Telegram, install, schema/migration, auth/config, git-history mutation hoặc deploy. Bot vẫn giữ trạng thái tạm tắt.

Phần còn lại gồm T004–T007, T018, T021–T022, T024–T026, T029–T033. Độ sâu/đa dạng, learning transfer, 120-family corpus, heldout/human comparison và release gates vẫn mở; tiến độ không được suy thành hoàn thiện toàn kế hoạch.

## Đợt 7 — T024: lọc và mở lại transcript, còn phần metadata

**17/33 task hoàn tất; 16 task mở.** T024 có implementation mới nhưng chưa tick vì reply chain và liên kết artifact chưa được lưu nhất quán. Xem [contract](history-evidence.md). Không đổi schema, shape dữ liệu lưu hoặc auth/policy.

- `search_history` giữ truy vấn thông thường và thêm senderUserId, cửa sổ ISO có timezone, sourceRef, radius và byte cap. Query có filter chỉ dùng transcript có metadata phù hợp; không suy thời gian/người gửi từ summary. Topic đến từ executor, model không chọn scope khác. Unknown topic không khớp yêu cầu có topic.
- Reference chat/date/line/SHA-256 mở đúng dòng; append/restart giữ hợp lệ, thay nội dung làm stale. Khi mở lại, đọc correction và opt-out hiện tại. Unknown-topic source chỉ trả anchor; known-topic chỉ trả tối đa hai dòng liền kề mỗi phía cùng topic, không gọi đó là reply chain.
- Reader mới giới hạn 30 file ứng viên, 2 MiB, 10.000 dòng, directory listing tối đa 1.000 entries; lọc ngày UTC trước quota. Đóng gói JSON evidence tối đa 12 KiB mặc định/24 KiB tối đa, đo UTF-8 và bỏ nguyên unit. Nếu anchor không vừa thì không trả hàng xóm thay nó. Giữ excerpt 320 ký tự cho API `/history` cũ. Legacy aggregate search báo scanMetrics unavailable; giới hạn reader mới không được suy là instrumentation đầy đủ của mọi nguồn legacy.
- **[102/102 tests, 8 file](history-evidence-tests.json)** đạt trong 40.59 giây trước sửa tương thích `/history` và hai edge cases bổ sung. **[49/49 tests cuối, 4 file](history-final-tests.json)** đạt trong 10.79 giây sau các sửa cuối, gồm 12 history tests. Hai bộ có giao nhau, không cộng thành coverage. Typecheck/build sau source cuối đều PASS. Diff whitespace check đạt.
- Lệnh tích hợp: `npm test -- tests/history-evidence.test.ts tests/agent-v2.test.ts tests/hardening-sprint.test.ts tests/member-intelligence.test.ts tests/hybrid-rag.test.ts tests/knowledge-correction.test.ts tests/openai-chat-provider.test.ts tests/e2e-ai-pipeline.test.ts --maxWorkers=1 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/history-evidence-tests.json`.
- Lệnh kiểm tra cuối: `npm test -- tests/history-evidence.test.ts tests/agent-v2.test.ts tests/knowledge-correction.test.ts tests/openai-chat-provider.test.ts --maxWorkers=1 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/history-final-tests.json`; sau đó `npm run typecheck` và `npm run build`.
- Lần đầu 9/10 pass: fixture correction truyền nhầm tên trường user ID, gây lỗi SQLite bind. Đã sửa fixture đúng API; không nới validation hoặc sửa storage để test qua. Rà soát source theo checklist gStack phát hiện tương thích `/history`, omission anchor và quota theo ngày; đã sửa và thêm regression. Đây là self-review, không phải independent review.
- Kiểm tra Docker đọc-only: container `cuc-suc-bot` vẫn **created, running=false**; `DISABLED_GROUP_IDS` trong container và hai env local giữ nhóm người dùng yêu cầu. Không start/recreate/deploy hoặc gửi Telegram trong đợt này. Code build mới chỉ ở `dist` local. Không package/model download, migration, full suite, commit/push.

[Scope/hash/document check](change-scope-wave7-check.json) đối chiếu baseline và allowlist tích lũy. Không có MCP graph trong danh sách tool của lượt này; discovery dùng source/rg. Ai-memory được tra đầu lượt, nhưng trạng thái hiện hành dựa vào files, test artifacts và Docker đọc trực tiếp.

Các gap T018, T021–T022, phần còn lại T024–T026, T028–T033 và gate quyền T004–T007 vẫn giữ nguyên. Mục tiêu hoàn thiện toàn kế hoạch còn active; không suy unit-test pass thành chất lượng model, transfer/human acceptance hoặc production readiness.

## Đợt 6 — T023: capability theo thao tác

**17/33 task hoàn tất cục bộ; còn 16 mở.** T023 đã có capability contract, adapter evidence và integration vào catalog/discovery/pipeline. Các mốc đợt 5 trở xuống là lịch sử. Xem [thiết kế và giới hạn](capability-evidence.md).

- Năm trạng thái available/unsupported/unconfigured/degraded/unknown đi cùng checkedAt, expiresAt và evidence code. Tạo ảnh/sửa ảnh có snapshot riêng; health không attests endpoint. HTTP status có nguồn transport, không parse chuỗi lỗi model để đoán support. Bằng chứng execution hết hạn sau 5 phút hoặc mất khi service được tạo lại. Override model không xác nhận model mặc định.
- Catalog không đồng nhất có schema với readiness. Discover giữ JSON schema array và thêm x-operation-capability; quyền mở schema không đổi. Prompt ban đầu, đường scheduled/no-action và observation trước synthesis nhận snapshot. Không thêm probe mạng khi xem capability hoặc tool công khai mới.
- [Scoped result](capability-tests.json): **77/77 test, 6 file, 33.26 giây, không skip**; gồm 11 capability tests và integration pipeline mới. **Typecheck/build PASS.** Các test transport dùng fetch giả và artifact synthetic; không chứng minh provider/model thật đang available.
- Lệnh test: `npm test -- tests/operation-capability.test.ts tests/image-generator.test.ts tests/e2e-ai-pipeline.test.ts tests/openai-chat-provider.test.ts tests/group-message-router.test.ts tests/v17-autonomous-action-rag.test.ts --maxWorkers=1 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/capability-tests.json`.
- [Scope/hash](change-scope-wave6-check.json): `node specs/012-intelligence-and-learning/verify-corrections.mjs --capabilities`. Diff check phát hiện dòng trống thừa cuối actions/types.ts; đã chỉnh, không đổi hành vi. Không package, migration, auth/policy, production config, full suite, provider probe, Telegram, start/deploy, commit/push.

Instrumentation runtime chi tiết hiện phủ image generation/editing; thao tác khác giữ unknown đến khi có evidence riêng. Đây là hoàn thành plumbing/contract T023, không phải tuyên bố mọi công cụ đã hoạt động hay intelligence/model-quality gates đạt. T018, T021–T022 và các task chưa tick tiếp tục mở, mục tiêu toàn bộ kế hoạch vẫn active.

## Đợt 5 — correction và retraction, T021 đang triển khai

**16/33 task hoàn tất, còn 17 mở.** T021 có thêm implementation và regression nhưng chưa tick vì còn semantic retraction, context đang chạy và global promotion/provenance/transfer gate. Xem [contract và giới hạn](correction-retraction.md). Các mốc T017/đợt 3 bên dưới là lịch sử.

- Correction chỉ retire ứng viên khớp toàn bộ claim và topic, bảo toàn member ownership. Admission, bản thay thế, supersedes_id, trạng thái và FTS/vector cùng transaction; lỗi/rejection không làm mất bản cũ. Thông báo/observation không báo thành công khi không có savedItem.
- Projection từ correction hiện hữu lọc Q&A, document excerpt, memory/summary/transcript/archive và restart view; raw source giữ nguyên. Admission nền không nạp lại claim đã rút. Member self-correction không ẩn lịch sử của người khác; restoration tường minh được phân biệt với lời bổ sung. Không migration.
- AutoCompiler/SleepMiner bị chặn khi tái tạo nguyên mechanism đã retire hoặc enrich non-candidate; passive supersede giới hạn candidate. Cognitive correction kiểm successor tồn tại cùng scope và rollback link/lifecycle cùng nhau. Literal matching chưa bảo đảm semantic paraphrase, cache/context đang chạy hoặc bản sao vault.
- [Scoped result](correction-tests.json): **80/80 test, 11 file, 24.00 giây, không skip**; gồm 18 correction tests. **Typecheck và build PASS** sau khi sửa lỗi thứ tự khởi tạo store được typecheck phát hiện. Không cộng kết quả với các mốc trước. [Scope/hash](change-scope-wave5-check.json), lệnh `node specs/012-intelligence-and-learning/verify-corrections.mjs`.
- Lệnh test: `npm test -- tests/knowledge-correction.test.ts tests/rag-v4-docs-and-correction.test.ts tests/rag-v9-learning.test.ts tests/knowledge-store.test.ts tests/group-observer.test.ts tests/learning-admission.test.ts tests/v13-cognitive-os.test.ts tests/v15-living-cognitive-graph.test.ts tests/hybrid-rag.test.ts tests/disabled-groups.test.ts tests/group-message-router.test.ts --maxWorkers=1 --reporter=default --reporter=json --outputFile=specs/012-intelligence-and-learning/correction-tests.json`.
- Source review theo checklist SQL/data, side effects, lifecycle và scope phát hiện đường thông báo success giả cùng projection có thể mở rộng member correction; đã sửa, thêm regression. Đây là self-review có giới hạn, không phải independent review hay đầy đủ gStack PR workflow.
- `git diff --check` theo phạm vi đạt. `docker compose ps -a --format json` xác nhận bot vẫn **created**, chưa chạy. Không start/deploy code Spec 012, không gọi Telegram/model thật, cài package, migration, commit/push hoặc full suite. Nhóm người dùng yêu cầu vẫn tạm disable theo bằng chứng vận hành ở mốc trước.

Bước tiếp theo vẫn là phần còn lại T021/T022 và T018, rồi các task chưa tick; goal toàn bộ kế hoạch giữ active. Chưa xác nhận intelligence quality, positive transfer, heldout/human gates hoặc production readiness.

## Mốc bổ sung T017 — tương tác và sở thích

**16/33 task hoàn thành cục bộ, còn 17 mở.** T017 bổ sung guidance theo yêu cầu hiện tại, suppression của inferred profile bị bác bỏ và admission của sở thích bền vững; xem [contract/giới hạn](interaction-preferences.md). Các mốc đợt 3 và trước đó bên dưới là snapshot lịch sử.

- Assessment hiện hữu chọn mode/length/profileUse có evidence refs, không thêm model call. Prompt ưu tiên yêu cầu cách nói hiện tại; profile ignore không xuất hiện trong generation. Không tự viết sở thích từ guidance một lượt.
- Profiler chỉ thay communicationStyle ở field được khai báo update/retract với exact source ID thuộc tương tác mới, đúng người và nguồn có trong input. Legacy/không evidence giữ style cũ; retraction chỉ đưa field liên quan về neutral. Giữ shape persistence hiện hữu.
- Fixture phát hiện episodic question bị cắt ở 2.000 ký tự. Gate style loại source tại cap hoặc sau redaction, tránh học sở thích khi điều kiện cuối có thể đã mất. Source còn hợp lệ được đóng gói nguyên đơn vị; đây có thể làm tăng false rejection và cần đánh giá thêm.
- [Scoped tests](interaction-tests.json): **80/80, 5 file**, gồm interaction-preferences, member-intelligence, turn-assessment, e2e-ai-pipeline, openai-chat-provider. **Typecheck và build PASS.** Bộ 140 tests của mốc trước có giao nhau; không cộng hai bộ thành một tổng coverage.
- [Scope/hash](change-scope-wave4-check.json): chạy `node specs/012-intelligence-and-learning/verify-wave3.mjs --interaction`. T018 blind/depth/diversity, T021 correction qua summary/cache và các gate model/holdout vẫn mở. Fake semantic output chứng minh wiring/admission, không chứng minh model hiểu đúng mỉa mai hoặc mọi sở thích.

**Thao tác vận hành riêng theo yêu cầu mới của người dùng:** tạm disable nhóm được chỉ định trong `.env`/`.env.docker` và recreate container đã dừng bằng image hiện có, không build/pull/start. Container ở trạng thái created, running=false, có denylist và mount workspace đúng repo. Không deploy code Spec 012; không gửi Telegram hoặc tạo lịch bật lại. Bằng chứng cục bộ không chứa secret nằm tại `workspace/.bot/maintenance/group-disable-2026-12-15.json` (ignored). So sánh raw mount strings ban đầu không khớp; kiểm lại workspace bằng đường dẫn chuẩn hóa Windows/Docker Desktop đạt, không tuyên bố so sánh toàn bộ mount trước/sau đã đạt.

Bước tiếp theo: T018 và T021–T022, tiếp đó các gói/gate còn lại; mục tiêu toàn bộ kế hoạch tiếp tục active.

## Đợt 3 — task context, truy vấn tiếp nối và admission

Hoàn thành cục bộ **T015, T016, T019**; tổng **15/33**, còn **18 task mở**. Mục tiêu toàn kế hoạch vẫn active. Không mở rộng quyền auth/shared hoặc gọi các deferred requirement là done.

### Hành vi và giới hạn

- **T019:** admission kiểm explicit generation/delivery/validation cùng source status, chat và exact tool result index/name. No-tool document source vẫn học; failure/partial/denied/unknown và lời đáp model không được làm nguồn học. Candidate có content-versioned opaque source links và boundary chưa kiểm chứng độc lập. Fallback giữ một nguồn nguyên vẹn ≤900 ký tự; source không vừa hoặc không có utility synthesis thì bỏ. Không tự enrich/supersede non-candidate. Chi tiết năm loại memory và các đường passive-mining/owner-vault còn mở ở [admission](learning-admission.md).
- **T015:** metadata chat/topic/user/message/thread/timestamp và người nhận lời bot đi theo live context. Tách topic trước thread matching; lời bot dành cho đúng người vẫn được giữ khi thread bị phân đoạn. Transcript sau restart không tự phục hồi tác vụ live. TTL 20 phút, tối đa 12 turn và 9.000 ký tự serialization; giữ nguyên hoặc bỏ nguyên turn, không cắt điều kiện cuối. Assessment có sẵn chọn evidence refs cho goal/constraint/pending question; ID không có trong input bị bỏ, legacy thiếu selection là unknown. Stop bỏ dialogue/artifact khỏi task view; verifiedResults đến từ executor success, không từ lời bot. Không thêm planner call hoặc durable task state; cancellation queue thuộc T028. Xem [task context](task-context.md).
- **T016 / R3:** rewriter dùng effective context thay lịch sử chung; ordinal/pronoun vẫn được xử lý khi có entity hoặc câu >160 ký tự. Original request được giữ nguyên, rewrite chỉ bổ sung giả thuyết tìm kiếm. Context nguyên đơn vị ≤6.000 ký tự, output ≤400; thiếu/UNKNOWN/lỗi/timeout trở về query gốc và đưa trạng thái unresolved cho lượt generation hiện hữu hỏi rõ. Chưa chứng minh tỷ lệ hiểu đúng entity/time trên model thật; utility timeout chưa cancel underlying request.

### Kiểm chứng

[JSON scoped suite](implementation-wave3-tests.json): **140/140 tests, 12 file, không skip**. Chạy với một worker, không chạy build cạnh tranh cùng suite. Các file: e2e-ai-pipeline, learning-admission, v13-cognitive-os, v15-living-cognitive-graph, web-source-recovery, task-context, disentangled-threads-v6, media-retrieval, rag-v4-docs-and-correction, multimodal-face-v8, group-message-router, turn-assessment.

Sau suite, typecheck chỉ ra implicit-any tại Object.values của selection. Đổi sang ba array được định kiểu rõ ràng; **npm run typecheck** và **npm run build** PASS, kiểm lại **task-context + turn-assessment: 28/28 PASS**. Không cộng 28 vào 140 vì các test giao nhau. Build chỉ tạo dist cục bộ.

Trong phát triển có hồi quy mất antecedent bot khi scope filter quá chặt; đã thêm forUserId cùng fixture phân biệt đúng/sai người nhận, giữ nguyên kiểm tra publish một lần. Một lần suite chạy đồng thời build gặp lỗi trong image fixture; chạy riêng fixture đạt 1/1, suite sau đó một worker đạt 140/140. Đây là quan sát về test run, chưa đủ kết luận nguyên nhân lỗi timing; không tăng timeout để bỏ qua lỗi.

[Scope/hash check](change-scope-wave3-check.json), chạy bằng `node specs/012-intelligence-and-learning/verify-wave3.mjs`, so với baseline đầu đợt 1; bảo toàn file ngoài allowlist và package-lock, kiểm task ledger/local links. Artifact ghi hash source/test hiện tại; JSON 140 tests được tạo trước sửa kiểu, suite 28 tests chạy sau sửa kiểu.

### Việc tiếp theo

1. **T017–T018:** precedence của preference, rút sở thích, lắng nghe/phản biện/hỗ trợ và đo chiều sâu/đa dạng bằng evidence; không dùng mock format pass thay human quality.
2. **T021–T022:** correction/retraction qua summary/cache, nguồn dẫn xuất và transfer/counterexample; giữ candidate khi chưa đủ bằng chứng.
3. **T004–T007, T023–T026, T028–T033:** giữ dependencies, phê duyệt thay quyền/config/persistence khi cần và toàn bộ 120 family/40 heldout/human gates. Không chạy model thật, tải model/package, migration, full suite, live Telegram, deploy hoặc git-history mutation ở đợt này.

## Các mốc kiểm chứng trước đợt 3

Ngày: 2026-12-15, Asia/Bangkok. **Đã hoàn thành cục bộ 12/33 task sau hai đợt; 21 task còn mở. Chưa deploy hoặc hoàn tất các gate intelligence/transfer/human.**

## Đợt 2 — terminal outcome, attribution học hỏi và tài nguyên

Hoàn thành thêm **T008, T009, T010, T020, T027**. Tổng cộng **12/33 hoàn tất, 21 còn mở**. T021 mới sửa nhánh tự đưa group asset vào vault; correction/retraction, provenance/transfer policy và toàn bộ admission T019 chưa hoàn tất. Mục tiêu triển khai toàn kế hoạch vẫn active; đây là mốc tích hợp cục bộ, không phải nghiệm thu toàn hệ thống.

### Hành vi đã sửa

- **F4 / T008:** verifier chạy trên payload cuối đã ghép receipts, kể cả final tools-disabled. Nếu vẫn bị chặn, dùng một câu báo chưa hoàn tất đã qua verifier; không mở lại tools hoặc gọi model vô hạn. Error fallback dùng thông báo cố định, không chuyển nguyên lỗi/provider output ra chat. Learned lessons vẫn advisory.
- **F5 / T009–T010:** một recordTurn duy nhất trong finally, sau kết quả gửi, elapsed thực từ lúc bắt đầu xử lý queue item. Không ghi chat/thread history, applied reply hay compiler trước receipt của câu trả lời. Gửi thất bại, một phần hoặc thiếu receipt không tự gửi lại vì có thể đã có prefix trên Telegram. Lỗi generation có thể gửi một thông báo an toàn nhưng vẫn ghi ok:false. Lỗi background sau delivery là soft error, không tạo record thứ hai hoặc gửi lỗi trùng cho người dùng.
- **Ý nghĩa outcome:** dùng shape hiện có, không migration. Provider/reactSteps mô tả generation; toolResults/mediaResults giữ trạng thái thực thi/biên nhận; error có stage generation/delivery/validation. ok:true chỉ khi generation hoàn tất, invariant pass, có receipt và mọi tool result là success. Nó không chứng nhận factual correctness hoặc mục tiêu người dùng đã được nghiệm thu. Partial, denied, failed, legacy unknown và pending consent không được suy thành success; không có receipt thì chưa xác nhận delivery.
- **T020:** assembler chỉ ghi retrieved; appliedAssetIds vẫn là tên API cũ cho danh sách được đưa vào prompt, không có side effect applied. Attribution cần receipt của reply và một asset ID được cite cùng nội dung liên quan, hoặc exact successful adapt_and_apply_asset receipt. Gọi một tool không credit mọi asset đã retrieve. DSL failure/boundary conflict trả partial và không applied. Positive feedback cần semantic positive cùng topic hoặc exact replied-message ID; feedback của người khác phải trỏ đúng reply. Citation/content overlap là bằng chứng sử dụng, chưa chứng minh lời giải đúng. Hai helped giữ active, không tự verified.
- **T021, một phần:** weekly consolidation báo nominees; không tự publish group knowledge vào Global Vault. Đường owner review hiện có vẫn tồn tại; provenance/transfer gate và correction/retraction còn phải hoàn tất. Chưa chỉnh auto-compiler hoặc các đường nhập tri thức khác, không tuyên bố SC-002/SC-005 đã đạt.
- **F7 / T027:** admission, eviction và release dùng cùng khóa async; active cold loads giữ RAM reservation. Model 400 MB đang tải chặn load 400 MB khác dưới cap 600 MB bằng lỗi capacity có thể thử lại, không tăng cap. Không đuổi model busy; release reconcile, failure/cancellation giải phóng reservation. Direct/background embedder warmup cũng giữ lease; capacity denial trả BM25 fallback và không vô hiệu hóa embedder vĩnh viễn. Idle timers đi qua coordinator. Face load chờ cả hai native sessions kết thúc và release session thành công nếu session kia fail.

### Bằng chứng

[implementation-wave2-tests.json](implementation-wave2-tests.json): **111/111 PASS, 12 file**. Bao gồm real pipeline/stores/executor với fake provider/Telegram; final draft bị lặp lại, accumulated receipt bị chặn, delivery throw/partial/timeout/cancelled/unknown, error reply sau generation failure, success sau receipt; message-delivery và media contracts; cognitive inclusion/use/praise/cross-user/nomination; cold-load reservations, failed-load cleanup, acquire/evict race, aborted admission, busy watchdog/idle timer và mocked direct/background warmup. Không tải model hoặc gọi native inference trong resource fixtures.

Typecheck và build đều PASS. Build chỉ tạo dist cục bộ. Tests v17 có contract cũ: fake provider chưa phân biệt assessment/final và còn đòi ordinary feedback cài enforcement. Đã sửa harness cho phases hiện hành và giữ assertion không cài precondition/playbook từ feedback; không đổi policy sản phẩm để đáp ứng expectation cũ. Các tests mới đòi citation/receipt/semantic-positive cho positive learning, thay vì chỉ trùng từ khóa.

[Kiểm tra phạm vi đợt 2](change-scope-wave2-check.json) đối chiếu với baseline trước đợt 1: 20 file source/test hiện hữu thay đổi trong allowlist tích lũy, 161 file giữ nguyên, không có thay đổi ngoài danh sách; package-lock giữ nguyên. Artifact ghi hash của source/test đợt 2 và bốn file mới qua hai đợt. Kiểm tra 12 tài liệu/107 local links không có lỗi; scoped git diff --check đạt. Các con số đợt 1 bên dưới là snapshot lịch sử, không phải tổng hiện tại.

Đường lỗi pipeline dùng fault injection; chưa kiểm chứng Telegram/network thật hoặc cancellation toàn queue. RAM là trọng số engine khai báo, không phải RSS đo trên model thật. Capacity hiện fail-fast khi model khác busy; bounded queue/deadline propagation thuộc T028. Chưa chạy full suite, provider thật, migration, thay auth/constitution/production config, install, commit/push hoặc deploy. SC-003/004/005/006 cần corpus/holdout/transfer, human paired review và timing/cost như evaluation contract.

### Công việc tiếp theo giữ nguyên ưu tiên

1. T019: compiler nhận evidence/outcome theo claim, không dùng attempted tools hoặc câu trả lời model làm chứng cứ thành công; vẫn cho học từ nguồn hợp lệ không cần tool.
2. T021–T022: correction/retraction không hồi sinh qua summary/cache; transfer evaluation và policy trước global promotion.
3. T015–T018: task context, effective retrieval context, preference precedence và độ sâu/đa dạng phân tích.
4. Tiếp tục T004–T007, T023–T026, T028–T033 theo dependencies và các approval gate hiện hữu. Chưa giảm 120 family, 40 holdout hoặc tiêu chí human win-rate để đóng kế hoạch.

## Lịch sử đợt 1

## Đợt 1 — kết quả thực hiện

Hoàn thành T001–T003 và T011–T014 trong phạm vi fixture/component offline. Baseline gồm HEAD, inventory thay đổi sẵn có, hash source/test/lockfile và cấu hình provider giả tại [implementation-baseline.json](implementation-baseline.json). Không đọc credentials hoặc tự thay provider thật. Repo thiếu script `check-prerequisites.ps1` và `.specify/feature.json` còn trỏ Spec 001; đã kiểm tra trực tiếp bộ Spec 012, không bootstrap hay sửa selector toàn repo. Không có extension hooks/checklists riêng cần chạy.

- **R1:** SQL lọc eligibility trước cosine/top-8: active/unexpired/high-confidence KB, open decisions, QA chưa opt-out và chunk còn tồn tại đúng loại. Closed/stale/opted-out records không chiếm quota. Vẫn giữ group DB isolation, lexical fallback và giới hạn output; chưa thay thuật toán scan toàn bộ vector hợp lệ bằng ANN.
- **R2:** Giữ đầy đủ text của record/chunk đã lưu khi retrieval. Packer giữ nguyên từng khối; không vừa thì bỏ cả khối và báo thiếu. Cognitive block giữ mechanism, domain rules, mọi failure boundary và contradiction rationale; chỉ asset được đóng gói mới nhận applied attribution. Bỏ clipping 950/1100 ký tự tại prompt builder; payload RAG+cognitive chung tối đa 2.300 ký tự, không tính heading. Các trích đoạn/chunk đã bị cắt khi ingest chưa được khôi phục; mở nguồn đầy đủ thuộc WP-05.
- **R4:** Evidence có hit ID, source ref công khai hoặc opaque local ID, ngày, attribution và status. URL bỏ query/fragment có thể chứa signed token; đường dẫn file nội bộ không được đưa vào source field của prompt. `active`, `open`, `historical statement` không được gọi là đã xác minh sự thật. Chỉ dedupe text giống nhau cùng nguồn đã biết; chưa suy lineage giữa Q&A và summary khi thiếu metadata.
- **Test drift:** cập nhật heading advisory, denied observation không lộ hồ sơ và search-only photo alias. Media happy-path dùng username xác định; không khôi phục cơ chế đoán alias hoặc gửi ảnh trong search để test xanh.

## Kiểm chứng đợt 1

| Kiểm tra | Kết quả / artifact |
|---|---|
| Baseline ba file test cũ | 13 pass / 3 fail; [baseline-tests.json](baseline-tests.json) |
| Red regression eligibility sau khi sửa fixture | 0 pass / 2 fail khi dùng đúng HybridRagIndex ở HEAD baseline; source mới được khôi phục sau phép thử; [eligibility-before.json](eligibility-before.json) |
| Regression RAG mới | 8/8 pass: ninth eligible, expiry/confidence/opt-out, lexical fallback/group isolation, trailing correction, provenance, budget, prompt cuts, source dedupe/path/query privacy |
| Scoped integration | **104/104 test, 11 file, 22.26 giây**; [implementation-tests.json](implementation-tests.json) |
| `npm run typecheck` | PASS |
| `npm run build` | PASS; chỉ tạo build local trong `dist`, không deploy |
| Starter dataset | 12 family development tại [replay-development.json](replay-development.json), nằm trong 80 dev dự kiến; chưa có 40 heldout |
| RAG module ablation | **1/5 → 5/5** component contracts, cùng corpus/manifest hash; 4 case trực tiếp đổi theo HybridRagIndex, case cognitive là control với code hiện tại ở cả hai nhánh; [replay-comparison.json](replay-comparison.json) |

Lệnh scoped integration:

```text
npm test -- tests/rag-evidence-contract.test.ts tests/hybrid-rag.test.ts tests/rag-v4-docs-and-correction.test.ts tests/v13-cognitive-os.test.ts tests/v15-living-cognitive-graph.test.ts tests/member-intelligence.test.ts tests/rag-v9-learning.test.ts tests/turn-assessment.test.ts tests/e2e-ai-pipeline.test.ts tests/openai-chat-provider.test.ts tests/media-request-contract.test.ts --maxWorkers=2
```

Replay hiện hành chạy sau build bằng `node specs/012-intelligence-and-learning/replay-wp02.mjs --output specs/012-intelligence-and-learning/replay-after.json`. Ablation chỉ thay compiled HybridRagIndex bằng source baseline được hash xác nhận; các module khác giữ bản hiện tại, rồi khôi phục compiled file. Vì vậy **1/5 không phải chất lượng toàn bot trước nâng cấp**. Năm family chạy 20 mẫu timing mỗi family, không phải 100 tình huống độc lập. DEV-002 có regression riêng; DEV-007…DEV-012 chưa được model-evaluate.

Case eligible decision tăng recall từ 0/1 lên 1/1, precision đầu ra mới 1/1; đó là một fixture vector giả, không đo chất lượng embedding. Case đính chính giữ 660 thay vì 218 ký tự evidence; prompt ước lượng tăng 374 → 497 token bằng heuristic chars/3.6, không phải tokenizer/provider usage. Giới hạn payload mới 2.300 so với hai giới hạn cắt cũ cộng lại 2.050 ký tự; đổi này ưu tiên giữ điều kiện và nguồn, không được mô tả là giảm token.

Timing component có tăng và giảm: p95 case provenance khoảng 2.29 → 5.63 ms, cognitive control 9.39 → 6.89 ms. Mẫu nhỏ, cache/JIT và nhiễu máy ảnh hưởng; không kết luận tối ưu latency. Chưa đo queue/model/network/Telegram, provider token/cost hay production p95. **SC-006 và các gate chất lượng heldout/human chưa đạt bằng bằng chứng này**; phải đo và xử lý ngưỡng >20% trước quyết định release tương ứng.

Hai fixture ban đầu bị ingestion near-duplicate merge nên không tạo đủ 9/10 record; đã chuyển sang seed SQL chính xác để cô lập candidate eligibility rồi tái hiện red trên baseline. Fixture boundary dài vượt giới hạn admission cũng được chỉnh về chuỗi hợp lệ vẫn dài hơn ngưỡng cắt cũ. Không sửa schema hoặc nới guard để test qua. [regression-before.json](regression-before.json) giữ bằng chứng lần đầu và cả lỗi harness, không dùng toàn bộ số fail trong đó làm số lỗi sản phẩm.

## Phần còn lại và giới hạn

Đối chiếu [phạm vi thay đổi](change-scope-check.json): 181 source/test đã khóa trước khi sửa, 9 file có thay đổi đúng allowlist và 172 file giữ nguyên; thêm một packer và một regression suite. Không có thay đổi source/test ngoài phạm vi; package-lock giữ nguyên. Task ledger khớp 7 hoàn tất/26 còn mở. Các sửa có sẵn trước lượt này vẫn được bảo toàn, không quy toàn bộ `git diff` của pipeline/prompt/cognitive cho đợt nâng cấp mới.

R3/context và tương tác WP-03; admission/lifecycle/transfer F6/R5 thuộc WP-04; capability/source expansion WP-05; F1–F3, F4–F5, F7 thuộc WP-06/07/08 vẫn mở. Chỉ attribution của asset bị bỏ khỏi prompt được sửa ở đợt này; inclusion của asset còn được đưa vào prompt vẫn có lifecycle `applied` cũ, chưa được tuyên bố sửa F6. Không chạy model thật, gửi Telegram, tải model, full suite, migration, thay auth/constitution/config, commit/push hay deploy.

## Lịch sử lượt lập kế hoạch trước triển khai

Các mục bên dưới mô tả lượt hợp nhất tài liệu trước khi có đợt code ở trên; không phải trạng thái source hiện tại.

## Phạm vi thay đổi

- Hợp nhất đánh giá F1–F7, R1–R5 và năng lực hiểu người/phân tích/tương tác/học hỏi vào báo cáo 15/12.
- Cập nhật trạng thái và liên kết của bốn tổng hợp 14/12, README và ARCHITECTURE; giữ bằng chứng triển khai trước ở Specs 003–011.
- Bổ sung plan 9 gói, backlog 33 task và evaluation contract 120 family (80 dev/40 held-out); toàn bộ implementation task còn mở.
- Chưa sửa source/test/config, cài dependency/model, migration, auth/policy/constitution, git history hay runtime. Không ghi thêm ai-memory hoặc sửa Codex memory trong lượt lập tài liệu.

## Kiểm tra tài liệu hiện tại

Kiểm tra bằng Node trên 12 tài liệu trong phạm vi: **87 local links tồn tại**, Markdown fences cân bằng, không có Unicode replacement character; **33 task ID duy nhất, tất cả chưa tick**, **9 work packages**; bảng dữ liệu cộng đúng **80 dev + 40 held-out = 120**. Backlog có mapping đủ FR-001…FR-010, NFR-001…NFR-005 và SC-001…SC-006. Kiểm tra tự động này không chứng minh nội dung/thiết kế đã được thực hiện.

`git diff --check -- README.md ARCHITECTURE.md docs/architecture specs/012-intelligence-and-learning` không báo lỗi trên tracked diff. Các file mới/untracked được kiểm tra riêng vì Git diff mặc định không bao gồm chúng. Đối chiếu SHA-256 trước/sau cho **186 file source/test, package manifests, env examples và constitution: không file nào thay đổi**. Không đọc secret `.env` để làm phép so sánh này.

## Bằng chứng kế thừa, không chạy lại trong lượt này

| Kiểm tra trước đó | Kết quả | Giới hạn |
|---|---|---|
| Typecheck của review hệ thống | PASS | Không phải build/deploy mới |
| Scoped system suite | 104/104, 9 file, 18.00 giây | Không phải full suite; không phủ định F1–F7 |
| Scoped intelligence suite | 32 pass, 3 fail, 35 test, 7 file, 7.60 giây | Failure points được ghi trong spec/report; assertions phía sau chưa được chạy tới |
| F1–F7 | Tái hiện offline với module thật và dependency giả; F2 dùng file giả trên filesystem Windows | Không chứng minh exploit production hoặc tỷ lệ xảy ra |
| R1/R2/R3 | In-memory retrieval/prompt/query probes | Không đo quality embedding hay final model toàn diện |
| Specs 003–011 | Verification/deployment artifacts lịch sử đã có trong repo | Không xác nhận runtime hoặc Telegram ngày 15/12 |

Không cộng hai scoped suite thành một tỷ lệ test tổng vì có file/test giao nhau. Không rerun code tests cho thay đổi chỉ tài liệu. Không chạy build, full suite, model/Telegram/network probe, dataset heldout hoặc deployment trong lượt hợp nhất.

## Trạng thái bàn giao

Yêu cầu và cách đo nằm ở [spec](spec.md)/[evaluation](evaluation.md); thiết kế/phụ thuộc/gates tại [plan](plan.md); công việc chưa làm tại [tasks](tasks.md). Bước triển khai đầu tiên đề xuất là WP-01 + WP-02; WP-06/07 chuẩn bị đóng các gate liên quan. Các thay đổi cần phê duyệt được nêu ở plan; lập kế hoạch không tự cấp quyền deploy/auth/migration.
