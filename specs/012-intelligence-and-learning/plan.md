# Kế hoạch sửa đổi và nâng cấp: trí tuệ, tương tác và học hỏi

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](code-wave14.md).

**Lịch sử đợt 13:** [T029, context freshness và source accounting](code-wave13.md). [Các quyết định persistence/provider/evaluation](pending-decisions.md) đã được cụ thể hóa; chưa tự thay schema/constitution. Các đợt bên dưới là lịch sử.

Ngày chốt kế hoạch: **2026-12-15, Asia/Bangkok**. Trạng thái: **22/33 task đã hoàn thành cục bộ; còn 11 task, chưa deploy**. Áp dụng cho working tree tại base HEAD `9525030`, bao gồm thay đổi chưa commit. Xem [verification](verification.md), [task context](task-context.md) và [learning admission](learning-admission.md) cho bằng chứng/giới hạn mới nhất. Mốc T017: ưu tiên yêu cầu tương tác hiện tại, rút profile suy đoán khỏi prompt khi bị bác bỏ; chỉ lưu style lâu dài với source ID hợp lệ. 80/80 scoped tests bổ sung, typecheck/build đạt; chất lượng model/human và correction qua summary/cache vẫn chưa nghiệm thu.

## Summary

**Đợt 10:** sửa stale lesson reuse tại RAG/handler và kiểm bằng replay memory off/trước sửa/sau sửa; **119/119 scoped tests, typecheck/build PASS**. Giữ 3/3 positive controls, chặn 6/6 stale cases (trước sửa 0/6), trên một support family synthetic. [Kết quả và giới hạn](learning-transfer.md). T021/T022 vẫn mở cho semantic/global/independent transfer; tổng 18/33 task không đổi.

**Đợt 9:** đã khóa 120 tình huống synthetic (80/40) cùng CLI audit/export/blind comparison/report; 14/14 scoped tests và 6/6 kiểm tra CLI mock đạt. [Thiết kế/cách chạy](evaluation-tooling.md), [verification](verification.md). T030 còn review độc lập về family/source, T018/T031 chờ output model và human review; tổng task hoàn tất giữ 18/33. Không đổi runtime bot, prompt hoặc policy trong đợt này.

**Ưu tiên sản phẩm cao nhất:** hiểu đúng con người và công việc, phân tích có bằng chứng, phản hồi linh hoạt, lưu tri thức đúng và vận dụng được ở tình huống mới. Không dùng số tool, số memory hoặc độ dài câu trả lời làm đại diện cho trí thông minh.

Kế hoạch hợp nhất [báo cáo hệ thống](../../docs/architecture/2026-12-15-system-review.md), bốn đánh giá ngày 14/12 và [Spec 012](spec.md). Spec quy định mục tiêu/FR/NFR/SC; tài liệu này quy định thiết kế, thứ tự và phụ thuộc; [tasks](tasks.md) là backlog; [evaluation](evaluation.md) là hợp đồng đo; [verification](verification.md) ghi bằng chứng và giới hạn. Các báo cáo cũ giữ giá trị lịch sử, không quyết định thứ tự triển khai mới.

Trong phạm vi: RAG, task context, chất lượng phân tích/tương tác, admission và lifecycle tri thức, capability/evidence, sửa lỗi F1–F7 và kiểm chứng. Ngoài đợt đầu: thay toàn bộ framework/database, huấn luyện trọng số, mở rộng sinh trắc học, cài dependency, triển khai production và thay chính sách chưa được duyệt.

## Technical Context

TypeScript strict, ESM, grammY, SQLite/FTS5, vector 384 chiều và RRF; local ONNX CPU; provider qua CLI/API/bridge đã có trong repo. `package.json` yêu cầu Node >=22; môi trường lập kế hoạch dùng Node 24.22.3. Không coi bản Node hay provider khả dụng ở máy này là bằng chứng runtime production.

Tái dùng `ai-query-pipeline`, catalog/discovery/executor, typed observations, scoped stores, source recovery, semantic assessment và các artifact contract từ Specs 003–011. Pipeline hiện lớn: chỉ chuyển logic sang module tập trung khi cần một ranh giới test cụ thể, không refactor toàn bộ cùng lúc.

Không thêm training VRAM trong giai đoạn này. RAM engine hiện là ước lượng khai báo, cần đo RSS và tải đồng thời. Bộ golden eval hiện hữu có thể warmup/tải model; kiểm tra cache và chế độ offline trước khi chạy.

## Constitution Check

| Ràng buộc | Cách đáp ứng / điểm cần quyết định |
|---|---|
| Quyền và sandbox | Executor vẫn là chốt quyền; retrieval/prompt/profile không cấp quyền. F1–F3 là gate cho đường bị ảnh hưởng. |
| Group/private và consent | Giữ scope và opt-out; không suy danh tính người trong ảnh từ người gửi; không mở quyền sinh trắc học. |
| Structured action và audit | Giữ Zod, typed outcomes, receipts; final validation không mở thêm tools. |
| Provider policy | Constitution yêu cầu official CLI, source hỗ trợ API/bridge. Ghi nhận chênh lệch để chủ dự án quyết định trước phát hành liên quan; chưa sửa constitution hoặc quyền truy cập. |
| Kiểm chứng | Focused tests + typecheck cho từng gói; build ở mốc tích hợp. Full suite chỉ khi phạm vi đủ rộng và được cho phép. |
| Quản lý thay đổi | Lượt lập kế hoạch chỉ sửa tài liệu; tiến độ triển khai tiếp theo được ghi tại verification. Auth/policy, persistence shape/migration, package/model downloads, production config/deploy và git history cần phê duyệt tương ứng. |

Không bootstrap `.specify/` lại. Spec 012 là living change record mới; không viết lại yêu cầu lịch sử của Specs 003–011. Nếu phát hiện một gói cần đổi schema, chuẩn bị hợp đồng dữ liệu, migration/backfill/rollback và tác động rồi mới xin quyết định. Không để việc đó chặn các sửa thuần logic đã tách được.

## Project Structure

| Phần | Điểm sửa dự kiến trong repo |
|---|---|
| RAG và bằng chứng | `src/storage/hybrid-rag-index.ts`, `history-search.ts`, `decisions-repo.ts`; `src/ai/prompt-builder.ts`, `context-budgeter.ts`, `query-rewriter.ts` |
| Ngữ cảnh và tương tác | `src/ai/turn-context.ts`, `generation-context.ts`, `thread-tracker.ts`, `turn-assessment.ts`, `member-profiler.ts`, `image-focus.ts`; pipeline/provider |
| Kho tri thức và học | `src/ai/cognitive-compiler.ts`, `cognitive-rag.ts`, `memory-consolidator.ts`; `src/storage/cognitive-asset-store.ts`, `knowledge-store.ts` |
| Quyền, dữ liệu và outcome | `src/ai/action-policy.ts`, `action-schema.ts`, `tool-discovery.ts`; executor, analytics actions, publisher, `sandbox-fs.ts`, `metrics-store.ts`, `domain-registry.ts` |
| Khả năng, tài nguyên và nguồn ngoài | catalog/discovery, `load_media`, group sync, `web-fetcher.ts`, `web-source-recovery.ts`, `safe-fetch.ts`, `local-ml-coordinator.ts` |
| Đo lường | Tests hiện có; `src/scripts/eval-rag.ts`, `eval-cognitive.ts`; fixture/report mới chỉ tạo khi triển khai WP-01/WP-09 |

Tên hợp đồng dưới đây là **thiết kế đề xuất**, chưa phải API hoặc schema đã tồn tại. Ưu tiên mở rộng kiểu/module hiện có; file mới phải có trách nhiệm riêng và verifier rõ ràng.

## Component Design & Contracts

### 1. Hiểu nhiệm vụ, suy luận và tương tác

Task context tối thiểu gồm mục tiêu hiện hành, ràng buộc tường minh, vai trò người tham gia, tham chiếu message/reply/artifact, nguồn đã kiểm chứng, câu hỏi chưa giải và trạng thái dừng/chờ. Giữ nguồn của từng kết luận; không coi summary do bot viết là chỉ thị mới của người dùng. Reuse working state trước; lưu unfinished task qua restart là quyết định persistence riêng.

Thứ tự ưu tiên ngữ cảnh: yêu cầu hiện tại và lựa chọn rõ ràng → reply/artifact đang được chỉ định → task context cùng scope → sở thích đã xác nhận → suy luận profile. Sở thích không vượt quyền hay sửa sự thật. Một lần yêu cầu trả lời ngắn không tự biến thành sở thích vĩnh viễn. Câu dừng/hủy phải kết thúc tác vụ cũ; nội dung được trích dẫn không được xem là lệnh mới.

Lượt generation hiện có chọn trả lời, truy xuất, tính toán, hỏi rõ hoặc phát triển phương án. Không bắt mọi câu chào qua planner riêng. Với phân tích phức tạp, đầu ra cần bằng chứng, giả định, phương án khác nhau về cơ chế/đánh đổi, khuyến nghị và điều kiện làm đổi khuyến nghị. Đây là tiêu chí đầu ra, không yêu cầu lưu chuỗi suy nghĩ nội bộ.

Phong cách thích nghi với trao đổi thường ngày, giải thích, khám phá, phản biện, thực thi hoặc hỗ trợ tinh thần. Đánh giá khả năng lắng nghe, sửa hiểu nhầm, bất đồng có lý do và tránh hỏi lại thông tin đã có. Không gán nhãn tính cách từ ít tin nhắn; không dùng regex tên người/câu mẫu hay tăng temperature làm giải pháp chính cho sự đa dạng.

### 2. Retrieval → nguồn gốc → evidence packing

Giữ original request cùng semantic query, entity roles, time range, source types và message/artifact refs. Rewrite chỉ là giả thuyết truy xuất. Chọn bằng chứng theo eligibility/scope/trạng thái trước khi quota bị lấp; nếu lọc hậu kỳ, phải bounded refill và báo thiếu ứng viên. Tăng top-k đơn thuần không đóng R1.

Mỗi đơn vị evidence giữ ID mở lại được, source/ref, ngày và tác giả khi biết, trạng thái/đính chính, đoạn liên quan cùng điều kiện áp dụng. Unknown phải hiện rõ. Deduplicate theo nguồn gốc; hai summary cùng nguồn không là hai xác nhận độc lập. Expansion mở đoạn gốc hoặc reply chain theo scope và ngân sách, không tự gọi mạng không giới hạn.

Một điểm phân bổ ngân sách cuối cùng cho evidence + cognitive blocks; không cắt chuỗi mù qua source ID, negation, correction hoặc failure boundary. Bỏ cả đơn vị giá trị thấp hơn, giữ excerpt rõ ràng và ghi lý do loại. Dành chỗ cho task context, kết quả tool, validation và câu trả lời. RRF score phục vụ xếp hạng, không phải xác suất đúng.

### 3. Kho tri thức và học có kiểm chứng

Năm nhóm logic dùng các store hiện có: working context; episodic history/outcomes; semantic facts/documents; procedural methods; interaction preferences. Không tạo năm database mới. Luồng admission: capture → classify → candidate → kiểm tra evidence/conflict/scope → validate → promote → reevaluate/retire.

Compiler nhận kết quả tool và outcome, không chỉ tên tool đã thử. Failed/unknown giữ ở episodic trace, không tăng độ tin cậy fact/procedure. Câu trả lời không dùng tool vẫn có thể học nếu có nguồn thích hợp; không đánh đồng “không tool” với “không bằng chứng”. Partial outcome chỉ cho phép claim có bằng chứng riêng, không nâng cả câu trả lời.

Phân biệt retrieved, included, used, helped và validated theo asset ID. Inclusion không chuyển candidate thành active. Feedback mỉa mai/mơ hồ không tạo credit. Positive transfer trên tình huống mới và correct non-use trên phản ví dụ là bằng chứng cần cho procedural promotion; hai lượt helped không tự đủ để công bố lên global vault. Quyền shared và provenance được kiểm tra riêng.

Correction giữ quan hệ supersedes và scope. Bài học hoặc preference bị rút lại không được summary cũ phục hồi; kiểm tra cả retrieval, cache và bản tổng hợp liên quan. Không xóa hàng loạt tri thức cũ: lập danh sách nghi vấn, giữ source history, thiết kế quarantine/retire trước khi thay persistence hay dữ liệu thật.

### 4. Outcome, năng lực công cụ và tài nguyên

Một turn có đúng một terminal outcome; phân biệt generation, execution, delivery và task completion. Receipt chứng minh delivery, không tự chứng minh đáp ứng yêu cầu. Ghi elapsed thực kể cả lỗi; queue wait đo riêng. Tái dùng observation/trace fields trước, không âm thầm đổi database.

Mọi câu trả lời cuối đi qua invariant verifier, kể cả hết vòng/budget; vi phạm chưa sửa được trả trạng thái/fallback xác định, không lặp model vô hạn hay cấp thêm tool. Bài học vẫn advisory; chỉ enforce invariant sản phẩm đã định nghĩa.

Capability theo thao tác gồm available/unsupported/unconfigured/degraded/unknown, checkedAt và evidence. Process healthy không chứng minh endpoint chỉnh ảnh hoạt động. Dùng trạng thái có sẵn và probe gần nhất; không gọi probe trả phí trên mỗi lượt. Task status phản ánh receipt/pending consent, không suy từ văn bản bot từng nói.

ML admission tính cả loading reservation và resident model; failure/cancellation trả slot, release đưa usage về budget đã định. Đo prefetch, assessment, retrieval, generation, tools, delivery và queue từ điểm bắt đầu phù hợp. Queue cap/remaining-budget propagation được quyết định từ baseline, không chỉ tăng timeout. DNS rebinding và IPv4-mapped IPv6 phải kiểm chứng bằng controlled transport trước khi tuyên bố exploit hoặc thiết kế thay transport.

## Thứ tự, phụ thuộc và cổng hoàn tất

Số WP là định danh, không có nghĩa phải làm hết WP-05 mới sửa quyền. Tuyến sản phẩm: **WP-01 → WP-02 → WP-03 → WP-04 → WP-05 → WP-09**. Gate WP-06/WP-07/WP-08 được thực hiện cùng đợt có đường bị ảnh hưởng; kiểm chứng offline của tuyến sản phẩm có thể tiến hành trước. Không cần chờ dataset hoàn hảo để làm regression R1/R2.

| Gói | Kết quả và phạm vi | Phụ thuộc | Nghiệm thu tối thiểu |
|---|---|---|---|
| **WP-01 — Baseline** | Khóa snapshot; 3 test drift; starter replay; thống nhất provenance và nhãn | Không | Regression phân biệt hiện trạng/đề xuất; không phục hồi side effect cũ để test xanh |
| **WP-02 — RAG đúng và đủ** | R1/R2/R4: eligibility, evidence identity, whole-unit packing | WP-01 | 8 closed + 1 open vẫn tìm được open; source/correction/conditions còn nguyên trong prompt; bounded khi thiếu nguồn |
| **WP-03 — Hiểu người và phân tích** | R3; task context, reference resolution, preference precedence, phản hồi đa dạng | WP-02 | Tiếp nối giữ đúng lựa chọn/chi phí; xen topic không đổi đối tượng; câu đơn giản vẫn tự nhiên; đo blind review |
| **WP-04 — Học đáng tin** | F6/R5; admission/outcome/attribution, correction và promotion | WP-02; WP-07 cung cấp outcome; WP-06 trước shared promotion | Failure không thành fact; inclusion không promote; evidence hợp lệ vẫn học; transfer và phản ví dụ đạt |
| **WP-05 — Khả năng và nguồn** | Capability, message expansion, structured history, artifact lineage, nguồn web | WP-02/WP-03; WP-06 cho data scope | Unknown/503 không thành ready; nguồn mở lại được; các nguồn sao chép không tăng corroboration |
| **WP-06 — Gate quyền/dữ liệu** | F1/F2/F3: delete_rule, canonical internal path, shared observation writes | WP-01; duyệt thay đổi auth/policy | Role/scope matrix; mọi đường write chặn đúng; Windows case/junction; hợp lệ vẫn chạy |
| **WP-07 — Gate đầu ra/outcome** | F4/F5: final verifier và terminal metric duy nhất | WP-01 | Budget-final không bypass; send throw/partial không double-count hay false-success |
| **WP-08 — Tài nguyên/vận hành** | F7; loading reservation, latency/queue budget; kiểm chứng safe-fetch | WP-01/WP-07 để đo; duyệt nếu thay policy/config | Cold-load/load failure/release đúng cap; báo p50/p95 phase/queue; chưa exploit thì ghi unresolved |
| **WP-09 — Đánh giá và phát hành** | Dataset hoàn chỉnh, ablation, blind review, quyết định model/reranker, convergence | Các gói được đưa vào release | SC-001…SC-006; không regression phạm vi; giới hạn evidence và rollback được ghi |

WP-05 trước hết mở rộng handler hiện có. `inspect_capabilities`, `get_message_context`, `get_task_status` là capability đề xuất, chưa cam kết thêm ba tool công khai. Sync/download chỉ bổ sung coverage/cursor/missing-file semantics khi fixture chứng minh cần. Nhà cung cấp tìm kiếm mới, persistent lineage hay task recovery là lựa chọn có điều kiện, không phải dependency của WP-02.

## Verification Plan

Chi tiết nhãn, mẫu số và bài thử nằm trong [evaluation.md](evaluation.md). Baseline đã biết: typecheck đạt; scoped suite 104/104 đạt; suite intelligence riêng 32/35 đạt, 3 lỗi kỳ vọng cũ. Các kết quả này thuộc lượt đánh giá trước, không được chạy lại trong lượt soạn kế hoạch.

| Gói | Suite hiện có ưu tiên; bổ sung regression đúng phạm vi |
|---|---|
| WP-01/02 | `hybrid-rag`, `rag-v4-docs-and-correction`, `v13-cognitive-os`; fixture prompt không mất source/boundary |
| WP-03 | `disentangled-threads-v6`, `member-intelligence`, `turn-assessment`, `e2e-ai-pipeline`, `openai-chat-provider` |
| WP-04 | `rag-v9-learning`, `v15-living-cognitive-graph`, `v13-cognitive-os`; transfer, corrections, inclusion/admission integration |
| WP-05 | `media-retrieval`, `image-focus`, `web-source-recovery`, `web-search-availability`; capability/degraded/restart fixtures |
| WP-06 | `action-authorization`, `sandbox-fs`, `v14-dynamic-domain-and-causal`; discovery → executor → store integration |
| WP-07 | `e2e-ai-pipeline`, `message-delivery`; final validation, metric và fault-injection |
| WP-08 | Coordinator concurrency regression mới; `v11-wave1-hardening` và controlled safe-fetch tests |

Lệnh mẫu theo repo: `npm test -- tests/hybrid-rag.test.ts tests/rag-v4-docs-and-correction.test.ts --maxWorkers=2`, sau đó `npm run typecheck`. Chọn suite theo diff; không chạy lại toàn bộ chỉ vì cập nhật tài liệu. `npm run build` ở mốc tích hợp; các script `eval:rag`/`eval:cognitive` không thay thế held-out evaluation. Không dùng dữ liệu hội thoại/ảnh thật trong fixture mặc định.

Mỗi gói cập nhật verification với diff/snapshot, câu lệnh, số test, failure chưa khép, benchmark và phạm vi mock/live. Source line anchors trong báo cáo là vị trí tại snapshot review, phải cập nhật nếu code di chuyển.

## Trade-offs, rollback và điểm quyết định

- Evidence đầy đủ dùng thêm token; đo chất lượng trên cùng budget trước khi tăng context. Metadata thiếu không được bịa để đủ contract.
- Gate học quá chặt có thể làm mất kiến thức hữu ích; luôn có positive-control learning và no-tool evidence case. Gate quá lỏng gây vòng lặp tự xác nhận.
- Profile giúp điều chỉnh cách nói nhưng có thể giữ hiểu nhầm; explicit preference, retraction và scope tests bắt buộc.
- Reservation có thể tăng thời gian chờ; đo concurrency và latency, không tăng RAM cap để che race. SSRF chưa có exploit không được gộp thành kết luận đã bị tấn công.
- Có thể thử revert từng gói chất lượng bằng thay đổi đã review, giữ source data; không rollback về quyền cũ có lỗ đã biết. Khi gate an toàn chưa đạt, giữ tính năng liên quan chưa phát hành.
- Migration/backfill nếu phát sinh phải có backup và rollback được duyệt riêng. Đổi provider/constitution, cài package/model, thay production và deploy cần quyết định cụ thể trước hành động.

**Lát cắt đầu tiên khi triển khai được yêu cầu:** WP-01 + WP-02 với regression eligible ninth decision và prompt giữ source/boundary, benchmark replay nhỏ trước/sau. Song song về thứ tự công việc, chuẩn bị diff reviewable cho WP-06/WP-07; chỉ thay auth khi được phép. Chưa hứa deadline hay chất lượng production trước baseline.
