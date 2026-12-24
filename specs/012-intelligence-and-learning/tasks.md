# Tasks: Intelligence, Interaction and Knowledge Learning

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](code-wave14.md).

**Lịch sử đợt 13:** T029 hoàn tất kiểm chứng controlled transport và DNS pinning. T021 thêm guard cho context đang chạy; T026 thêm accounting nguồn sao chép và deadline của lượt. **22/33 task hoàn tất cục bộ, 11 task mở.** Xem [báo cáo đợt 13](code-wave13.md), [verification](verification.md) và [quyết định còn cần chốt](pending-decisions.md). Bot vẫn dừng.

**Lịch sử đợt 12:** hoàn tất T004/T006; chặn stale embedding writes và retired promotion cho một phần T021. **214/214 scoped tests, 0 skip; typecheck/build PASS.** Xem [kết quả và giới hạn](code-wave12.md), [kế hoạch phần còn lại](remaining-plan.md). T007/T021 tiếp tục mở; bot vẫn dừng.

Ngày: 2026-12-15, Asia/Bangkok. **Đã hoàn thành cục bộ 22/33 task; còn 11 task mở.** Đợt 3 bổ sung T015, T016, T019: task context có phạm vi, truy vấn tiếp nối và admission tri thức có nguồn. Xem [verification](verification.md): 140/140 scoped tests đợt 3; 28/28 kiểm tra lại sau sửa kiểu, typecheck/build đạt. Chưa chứng minh intelligence trên model thật hoặc đạt mọi release gate. Đọc [plan](plan.md) và [evaluation](evaluation.md) trước khi thực hiện. Mốc T017: ưu tiên yêu cầu tương tác hiện tại, rút profile suy đoán khỏi prompt khi bị bác bỏ; chỉ lưu style lâu dài với source ID hợp lệ. 80/80 scoped tests bổ sung, typecheck/build đạt; chất lượng model/human và correction qua summary/cache vẫn chưa nghiệm thu.

Ưu tiên sản phẩm cao nhất là hiểu người, phân tích, tương tác và học hỏi. WP-06/07 là gate của đường liên quan, không thay thế ưu tiên đó. Tên file mới dưới đây là dự kiến. Mỗi task phải giữ các thay đổi chưa commit ngoài phạm vi và cập nhật verification của gói.

**Lịch sử đợt 11:** T005 hoàn tất canonical containment trên Windows; T006 provenance, T026 analytics validation/entity scope và T029 deadline/body cleanup được bổ sung. **105/105 scoped tests, 0 skip**. Xem [đợt 11](code-wave11.md) và [verification](verification.md); vẫn còn 14 task mở, chưa deploy/model/human acceptance.

**Lịch sử đợt 10:** chặn vận dụng bài học retired, kiểm version sau async selection và trước use/feedback; giữ TTL cho delayed reply. **119/119 scoped tests, typecheck/build PASS**. Replay ba nhánh giữ 3/3 đối chứng hữu ích, cải thiện ngừng dùng bản cũ từ 0/6 lên 6/6. Đây là component evidence từ một synthetic support family. Vẫn **18/33 hoàn tất, 15 task mở**; T021/T022 chưa nghiệm thu semantic/global/independent transfer. Xem [learning transfer](learning-transfer.md) và [verification](verification.md).

**Lịch sử đợt 9:** khóa 120 tình huống synthetic (80/40), tách nhãn/nguồn và thêm CLI audit/export/blind review/report. **14/14 scoped tests, 6/6 CLI checks** đạt; CLI checks dùng mock, không phải model/human evidence. T030 còn review semantic/source independence; T018/T031 chưa có kết quả chất lượng. Xem [công cụ đánh giá](evaluation-tooling.md).

**Lịch sử đợt 8:** T028 hoàn thành instrumentation và thiết kế queue/deadline, với **66/66 scoped tests, typecheck/build PASS**. Tổng **18/33 hoàn tất, 15 task mở**. Xem [turn budget](turn-budget.md). Bounded queue/deadline policy mới chưa được áp dụng production.

**Lịch sử đợt 7:** T024 đã bổ sung lọc sender/time, reference kiểm tra hash, mở nguồn theo scope và whole-unit byte cap; **102/102 scoped tests và 49/49 kiểm tra cuối đạt**. T024 vẫn mở do metadata reply/topic/artifact chưa được lưu nhất quán; xem [history evidence](history-evidence.md). Không cộng các bộ test có giao nhau.

**Lịch sử đợt 6:** hoàn thành T023 về capability theo operation, catalog/discovery và snapshot được cập nhật trước synthesis. **77/77 scoped tests, typecheck/build đạt**; xem [contract](capability-evidence.md) và [verification](verification.md). Tổng **17/33 hoàn tất, 16 task mở**. Đợt 5 bổ sung atomic correction/projection/guard cho T021 với 80/80 scoped tests; T021 vẫn mở vì semantic paraphrase, context đang chạy, vault propagation và provenance/transfer policy chưa nghiệm thu. Các bộ test có giao nhau, không cộng thành tổng coverage.

## Phase 1: Setup — WP-01

- [x] **T001 — Khóa baseline.** Ghi HEAD + diff/untracked inventory, cấu hình model không chứa secret, snapshot synthetic knowledge và phiên bản verifier. Đọc Specs 003–011 để không làm lại hành vi đã có. Đầu ra: manifest replay và bằng chứng baseline có ngày; không lấy deployment cũ làm trạng thái hiện tại.
- [x] **T002 — Sửa ba test lệch contract.** `v13-cognitive-os`: heading hiện hành nhưng vẫn kiểm tra nội dung/boundary; `member-intelligence`: denied observation và không mutation; `rag-v9-learning`: search-only, không gửi ảnh ngầm. Chạy lại ba file; xử lý cả assertion phía sau nếu lộ lỗi mới, không chỉ sửa chuỗi để xanh.
- [x] **T003 — Tạo starter replay 12 family thuộc phần development.** Bao phủ R1–R5, follow-up, preference override, counterexample, partial delivery và scope. Tách expected facts khỏi input; cố định seed/snapshot. Đây là tập nhỏ nằm trong 80 development, không phải 12 mẫu cộng thêm hay held-out.

## Phase 2: Foundational release gates — WP-06 / WP-07

### WP-06 — Quyền, sandbox và shared data

Phụ thuộc T001. T004/T006 được triển khai cục bộ theo chỉ thị “lập kế hoạch và triển khai luôn”; xem [ma trận quyền](remaining-plan.md). T007 đã chốt constitution/provider theo D1; còn credentials/runtime/promotion trước release. Offline WP-02/03 không phụ thuộc việc phát hành gói này.

- [x] **T004 — Khép F1 ở policy và executor.** Kiểm tra privileged catalog; đưa `delete_rule` vào metadata quyền/explicit intent phù hợp và enforce ở execution boundary. Integration discovery → executor → fake store: member không xóa, direct call cũng chặn, admin có intent hợp lệ vẫn xóa được, audit ghi đúng denied/success.
- [x] **T005 — Khép F2 bằng canonical internal containment.** `sandbox-fs.ts` dùng cùng quyết định cho read/list/write/media, case Windows và canonical parent của file mới. Fixture `.bot`/`.BOT`, absolute path, internal junction, external escape, sibling prefix; chạy trên Windows. Nếu quyền tạo junction không có, ghi skip, không tuyên bố đã phủ.
- [x] **T006 — Khép F3 ở cả hai write path.** `analytics-actions.ts`: `ingest_observation` và `evaluate_predictions(actualMetrics)` kiểm role/scope trước shared write; allowed owner/collector có nguồn và group-local hợp lệ vẫn hoạt động. Giá trị cập nhật không được gắn URL cũ gây hiểu nhầm; nếu API hiện tại thiếu biểu đạt thì trình riêng persistence proposal, không tự migration.
- [ ] **T007 — Chốt policy và review gói quyền.** Lập member/admin/owner × group/shared × discovery/direct/indirect matrix; xác định actor collector đáng tin và quyền shared promotion. Ghi quyết định về constitution official-CLI/API/bridge trước release liên quan. Không thay auth, config hoặc constitution khi chưa duyệt.

### WP-07 — Final validation và terminal outcome

Phụ thuộc T001; giao diện outcome phải ổn trước T022.

- [x] **T008 — Khép F4 trên mọi terminal path.** Pipeline chạy invariant verifier cho final draft kể cả hết vòng/budget, tools disabled. Integration dùng fake provider lặp lại output bị cấm: không lọt delivery, không vòng lặp vô hạn; output hợp lệ vẫn gửi. Giữ lesson advisory, không khôi phục keyword enforcement đã loại ở Spec 010.
- [x] **T009 — Khép F5 với một terminal record.** Pipeline/metrics ghi sau kết quả delivery, elapsed thực trong catch; phân biệt generation/execution/delivery/task completion bằng fields hiện có trước. Send throw/partial/timeout/cancellation đều không tạo cặp ok:true + ok:false cho một turn.
- [x] **T010 — Cố định outcome contract và fault injection.** Chạy `e2e-ai-pipeline`, `message-delivery`; kiểm receipt, pending consent, legacy unknown và khả năng gửi thành công sau lỗi model. Nếu phải đổi storage shape, tách proposal/migration gate; outcome unknown không suy thành success.

## Phase 3: User stories P1-A / P1-B — WP-02, RAG

Phụ thuộc T001–T003. Gói đầu tiên mang lại cải thiện intelligence có thể đo.

- [x] **T011 — Thêm regression R1 rồi sửa eligible candidate selection.** `hybrid-rag-index.ts` với in-memory SQLite: 8 closed score cao + open ở vị trí 9 phải trả open. Test thêm expired/superseded/cross-scope, vector unavailable và không đủ eligible; bounded fill không scan vô hạn. Không chỉ tăng k.
- [x] **T012 — Giữ source identity cho R4.** Formatter trả hit/source refs, ngày/attribution/status khi có và unknown khi thiếu. Có thể mở lại đúng nguồn; không bịa URL, không lộ path nội bộ. Dedupe Q&A/summary cùng nguồn trước corroboration.
- [x] **T013 — Khép R2 bằng evidence packing nguyên đơn vị.** Phối hợp formatter, prompt-builder, context-budgeter và cognitive output; bỏ clipping mù lần cuối. Fixture có correction/negation/source ở cuối giữ đúng ý hoặc bỏ cả unit, không giữ claim đã mất điều kiện; tổng budget vẫn bounded.
- [x] **T014 — So sánh WP-02 với baseline.** Chạy `hybrid-rag`, `rag-v4-docs-and-correction`, `v13-cognitive-os` và starter replay. Ghi evidence recall/precision, intact source, token/cost và lỗi; không suy chất lượng embedding từ vector giả.

## Phase 4: User stories P1-A / P1-B — WP-03, con người và phân tích

Phụ thuộc T014.

- [x] **T015 — Chuẩn hóa task context từ state hiện hữu.** `turn-context`, `generation-context`, `thread-tracker`, pipeline: mục tiêu, ràng buộc, reply/artifact, verified results và pending questions cùng scope. Fixture xen người/topic, TTL/restart, quoted instruction và stop/cancel; chưa lưu schema mới.
- [x] **T016 — Khép R3 qua context-aware retrieval query.** Giữ original request và entity roles/time/refs; dùng effective context đã ghép thay vì chỉ các lượt chung. Câu “phương án thứ hai, giữ ngân sách” và câu dài >160 ký tự vẫn truy xuất đúng; câu mơ hồ thực sự hỏi rõ. Lượt generation hiện hữu là mặc định, planner thêm phải qua thí nghiệm.
- [x] **T017 — Áp dụng preference precedence và tương tác phù hợp.** Prompt/member profile/assessment tôn trọng yêu cầu mới, sửa hiểu nhầm và rút preference. Fixture cần ngắn, phản biện, giải thích, hỗ trợ, tiếng Việt không dấu/mỉa mai; không gán personality label hay công bố profile suy đoán.
- [ ] **T018 — Kiểm chứng chiều sâu và đa dạng.** Replay so sánh bằng chứng/giả định/khuyến nghị/điều kiện đảo quyết định; các phương án phải khác cơ chế/đánh đổi. Blind review không thưởng dài dòng, câu chào không phát sinh ritual. Chạy scoped context/member/assessment/provider suites và báo chất lượng tách khỏi format pass.

## Phase 5: User story P1-C — WP-04, kho tri thức và học

Phụ thuộc T012–T014 và T010; shared promotion phụ thuộc T006–T007. Phân loại memory dùng store hiện có.

- [x] **T019 — Định nghĩa admission theo loại memory.** Map working/episodic/semantic/procedural/preferences vào store hiện hữu. `cognitive-compiler` nhận evidence và outcome thay vì chỉ executedTools. Fixture failed web, unknown legacy, partial claim và no-tool có nguồn; chỉ claim đủ điều kiện được học.
- [x] **T020 — Tách retrieval/inclusion khỏi use/helped/validation.** `cognitive-rag` và `cognitive-asset-store`: prompt inclusion không tự activate; credit theo asset ID và outcome. Counterexample, sarcastic praise, unrelated positive feedback không promote; explicit valid feedback vẫn có đường học.
- [ ] **T021 — Bảo toàn correction, retraction và global scope.** `knowledge-store`, compiler/consolidator: supersedes đúng claim; summary/cache cũ không phục hồi điều đã rút. Đánh giá policy global promotion sau hai helped; thêm provenance/transfer gate qua policy đã duyệt, không xóa hàng loạt dữ liệu cũ hay tự migration.
- [ ] **T022 — Chạy learning integration và transfer.** Dạy trên support/dev, test case mới và phản ví dụ trên snapshot đóng băng; memory off/current/proposed. Ghi positive transfer, correct non-use, false admission và loss of useful learning. Chỉ promote khi SC-002/SC-005 đạt; zero/negative transfer giữ candidate.

  Tiến độ T021/T022 đợt 10: kiểm lifecycle/version tại selection/use/feedback và direct adaptation; 119 scoped tests đạt. [Replay](learning-transfer.md) so ba nhánh với một support family synthetic, giữ positive controls và chặn stale reuse. Chưa đo independent semantic transfer, chưa giải quyết toàn bộ in-flight generation/vault propagation; giữ cả hai task mở.

## Phase 6: WP-05 — Năng lực công cụ, nguồn và artifact

Phụ thuộc T014/T016; scope tuân WP-06. Các tool mới chỉ thêm khi mở rộng API hiện tại không đủ.

- [x] **T023 — Cung cấp capability theo operation.** Catalog/discovery/adapter dùng evidence checkedAt và available/unsupported/unconfigured/degraded/unknown. Fixture process healthy nhưng image-edit 503, endpoint 404 và config thiếu; không trả ready từ ký ức bot hoặc gọi probe tốn phí mỗi lượt. Runtime evidence chi tiết hiện có cho image generation/edit; công cụ chưa có evidence giữ unknown. TTL/restart/model override và refresh trước synthesis được kiểm chứng offline; chưa xác nhận provider thật hoạt động.
- [ ] **T024 — Mở rộng message/history evidence có giới hạn.** Query filter thời gian/người gửi/chủ đề; source IDs mở reply chain/đoạn liền kề/artifact theo chat/topic và byte cap. Tái dùng `search_history`/store; chưa cần public `get_message_context`. Đợt 7 đã có filtered transcript retrieval và mở lại reference với byte cap, correction/opt-out/scope checks. Còn reply chain/artifact metadata xuyên ingestion, xem [contract](history-evidence.md).
- [ ] **T025 — Làm rõ artifact lineage, task status và coverage sync.** Nối source → crop/edit → receipt từ contracts Spec 006/007; không nhầm recipient với subject. Sync/download báo cursor, coverage, missing-file repair; status phân biệt pending consent/delivered/failed/unknown. Restart recovery hoặc durable dedupe chỉ vào implementation sau thiết kế persistence được duyệt.
- [ ] **T026 — Kiểm chứng nghiên cứu nhiều nguồn.** Mở rộng web/collector hiện có theo claim/time/source contract; dedupe nguồn sao chép, tính toán tại server, giữ 404/410 recovery và 403/429/challenge boundaries. Fake provider fallback, conflicting periods, all-failed, deadline. Provider thật mới/key/package chỉ thêm sau duyệt, không giả định chat API hỗ trợ search.

## Phase 7: WP-08 — Tài nguyên, ngân sách và network evidence

Phụ thuộc T001/T010. Gate tài nguyên áp dụng khi đưa đường tải ML liên quan vào release.

- [x] **T027 — Khép F7 bằng loading reservations.** `local-ml-coordinator`: serialize admission/eviction, giải phóng reservation khi fail/cancel, reconcile release. Hai cold-load 400 MB dưới cap 600 MB không kết thúc idle ở 800 MB; test busy lease, eviction/acquire race và warmup ngoài lease.
- [x] **T028 — Đo budget/queue từ đầu turn.** Pipeline/coordinator: queue wait và phase timings gồm prefetch/assessment/retrieval. Thiết kế remaining-time propagation, bounded queue và cancellation từ baseline; không tăng timeout/cap như bản vá mặc định. Đã nối process-local timing vào pipeline/coordinator, gồm failed phases và p50/p95 theo mẫu số; [thiết kế](turn-budget.md) đã chốt phạm vi. Config/policy mới vẫn cần duyệt trước khi bật production; SC-006 chưa nghiệm thu.
- [x] **T029 — Kiểm chứng safe-fetch có kiểm soát.** Fake lookup/transport/redirect cho DNS TOCTOU và IPv4-mapped IPv6, không network exploit. Phân biệt pure helper với full guard; nếu tái hiện bypass mới, thêm regression và thiết kế transport pinning riêng, bảo toàn redirect/byte limits.

## Final Phase: Verification & Polish — WP-09

Phụ thuộc các gói được chọn để phát hành, không bắt buộc cài reranker/fine-tune để đóng giai đoạn.

- [ ] **T030 — Hoàn thiện 120 family và khóa holdout.** 80 dev/40 held-out, split source/time/family trước tuning, kiểm near-duplicate và future-summary leakage. Ghi manifest/rubric, dataset version, denominator từng metric và exclusions có lý do; không ingest nhãn heldout vào memory. Đợt 9 đã khóa 120 tình huống synthetic, 24 contextual reserved, checksum/source cutoff và lexical audit; **còn review semantic/source independence**, đặc biệt 12 starter là mô tả component, chưa là 12 hội thoại độc lập đã nghiệm thu. Xem [tooling](evaluation-tooling.md).
- [ ] **T031 — Chạy ablation và blind comparison.** Baseline/current → eligibility/packing → context/learning → expansion; memory off/current/proposed; cùng source snapshot/tools/budget. Human win/tie/loss, context resolution, transfer, errors, p50/p95 và cost đầy đủ. Lặp stochastic trials không được đếm thành family độc lập.
- [ ] **T032 — Quyết định nâng model bằng dữ liệu.** Chỉ thử reranker/embedding/provider khác khi lỗi còn lại và lợi ích dự kiến rõ; package/model cần duyệt. Ghi quyết định adopt/defer/reject; LoRA/QLoRA/preference training chỉ khi có dataset sạch, model quyền truy cập phù hợp và ngân sách. Không gọi tăng số memory là fine-tune.
- [ ] **T033 — Review convergence và bàn giao release.** Map FR/NFR/SC → test/report; scoped regressions + typecheck + build theo diff, full suite chỉ khi được phép. Giải quyết hoặc ghi deferred rõ; không gọi deferred requirement là done. Chuẩn bị rollback không tái mở lỗ quyền, release note, runtime hash/fresh heartbeat và kịch bản Telegram có phép; chỉ deploy khi được duyệt. Không tạo automation theo dõi định kỳ mặc định.

## Traceability

| Requirement / phát hiện | Tasks chính |
|---|---|
| FR-001, FR-005; R3 | T015–T016, T024–T025 |
| FR-002 | T017–T018 |
| FR-003, FR-009 | T018, T026, T031 |
| FR-004; R1/R2/R4 | T011–T014, T024 |
| FR-006, FR-008; F6/R5 | T019–T022 |
| FR-007 | T017, T021 |
| FR-010 | T009–T010, T012, T019–T026 |
| NFR-001/NFR-002; F1/F2/F3 | T004–T007, T015, T021, T024–T025 |
| NFR-003; F5/F7 | T009, T027–T028, T031 |
| NFR-004/NFR-005 | T001, T007, T010, T025–T026, T032–T033 |
| F4 | T008, T010 |
| SC-001 | T004–T018, T021, T027, T033 |
| SC-002/SC-005 | T019–T022, T031 |
| SC-003/SC-004/SC-006 | T018, T028, T030–T031 |

Chỉ tick task khi có bằng chứng đúng phạm vi. “Thiết kế xong”, “test mock đạt”, “model probe đạt” và “production đạt” là các trạng thái khác nhau.
