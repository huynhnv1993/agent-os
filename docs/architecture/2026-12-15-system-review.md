# Rà soát hệ thống và đề xuất — 15/12/2026

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](../../specs/012-intelligence-and-learning/code-wave14.md).

**Mốc hiện hành — đợt 13:** [Đã triển khai T029 và phần tiếp theo T021/T026](../../specs/012-intelligence-and-learning/code-wave13.md). **22/33 task hoàn tất cục bộ, 11 task mở.** [Quyết định cần chốt](../../specs/012-intelligence-and-learning/pending-decisions.md) tách rõ provider policy, metadata/provenance/task recovery và model/human evaluation. Bot giữ dừng, chưa deploy.

**Lịch sử đợt 12:** [Kế hoạch còn lại](../../specs/012-intelligence-and-learning/remaining-plan.md) và [bản sửa đã triển khai](../../specs/012-intelligence-and-learning/code-wave12.md). T004/T006 hoàn tất; T007/T021 tiến thêm một phần. **214/214 scoped tests, 0 skip, typecheck/build PASS; 21/33 task hoàn tất, 12 mở.** Giữ bot dừng; chất lượng model/human và release gates chưa nghiệm thu.

**Lịch sử đợt 11:** [Bản sửa code và kiểm thử](../../specs/012-intelligence-and-learning/code-wave11.md): Windows canonical containment, source/metrics consistency, entity/date/numeric validation và web deadline/body cleanup. **105/105 scoped tests, 0 skip**; **19/33 task hoàn tất, 14 mở**. T005 được đóng; T006/T026/T029 mới hoàn thành một phần. Bot vẫn dừng, chưa deploy hoặc nghiệm thu model/human.

**Lịch sử đợt 10:** sửa cơ chế tái dùng bài học đã sửa/thu hồi. Direct adaptation chặn retired assets; RAG kiểm lại version sau async selection và trước use/feedback. **119/119 scoped tests, typecheck/build PASS**. [Ablation component](../../specs/012-intelligence-and-learning/learning-transfer.md) giữ 3/3 đối chứng hữu ích và chặn 6/6 tình huống stale reuse, so với 0/6 trước sửa. Một support family synthetic; chưa phải independent transfer/model-quality evidence. Tổng **18/33 task hoàn tất, 15 mở**, T021/T022 chưa khép toàn bộ; bot vẫn dừng, không deploy.

**Lịch sử đợt 9:** **18/33 task hoàn tất**, còn 15. Đã khóa **120 tình huống synthetic (80 phát triển/40 reserved)** và thêm công cụ tách nhãn, kiểm nguồn/thời điểm, tạo so sánh A/B và tổng hợp theo family. **14/14 scoped tests, 6/6 kiểm tra CLI mock đạt**, build/typecheck được ghi tại [verification](../../specs/012-intelligence-and-learning/verification.md). [Thiết kế/cách chạy](../../specs/012-intelligence-and-learning/evaluation-tooling.md), [manifest](../../specs/012-intelligence-and-learning/corpus/manifest.json). T030 còn review tính độc lập family/nguồn; T018/T031 chưa chấm model/human. Chưa đủ bằng chứng kết luận intelligence tăng. Bot vẫn `Created`, chưa chạy; không deploy.

**Lịch sử đợt 8:** T028 đo queue và phases từ đầu turn bằng clock đơn điệu, giữ failed timing và denominator; coordinator có admission wait/pending. **66/66 scoped tests, typecheck/build PASS**. [Thiết kế queue/deadline](../../specs/012-intelligence-and-learning/turn-budget.md). Timing mới ở bộ nhớ, không đổi persistence hoặc bật policy/production. Model/human/transfer và release gates còn mở.

**Lịch sử đợt 7:** tổng **17/33 task hoàn tất**, T024 triển khai một phần. `search_history` có lọc sender/time, mở lại transcript theo source hash, kiểm chat/topic/correction/opt-out và bỏ nguyên evidence unit khi vượt byte cap. **102/102 scoped tests; 49/49 kiểm tra cuối đạt**, các bộ có giao nhau. [Contract và phần còn thiếu](../../specs/012-intelligence-and-learning/history-evidence.md), [verification](../../specs/012-intelligence-and-learning/verification.md). Reply chain/artifact metadata và quality gates vẫn mở. Bot vẫn created/running=false; không deploy.

**Ưu tiên sản phẩm cao nhất:** hiểu người, phân tích, tương tác đa dạng và học từ kho tri thức. Đây là báo cáo hợp nhất; [Spec 012](../../specs/012-intelligence-and-learning/spec.md) quy định yêu cầu, [kế hoạch](../../specs/012-intelligence-and-learning/plan.md) chia 9 gói nâng cấp, [backlog](../../specs/012-intelligence-and-learning/tasks.md) có 33 task và [hợp đồng đánh giá](../../specs/012-intelligence-and-learning/evaluation.md) quy định cách nghiệm thu. Tiến độ triển khai từng gói được cập nhật bên dưới và trong verification. Gate quyền/độ tin cậy áp dụng trước phát hành đường liên quan, không thay thế ưu tiên trí tuệ. Suite intelligence trước đó đạt 32/35; kết quả 104/104 bên dưới thuộc bộ test khác.

**Kết luận về điều kiện phát hành:** cần khép kín quyền thực thi, xác nhận kết quả và điều kiện ghi tri thức trên các đường bị ảnh hưởng. Snapshot hiện tại có ba vấn đề P1 về quyền/phạm vi dữ liệu. Chưa có cơ sở thực nghiệm để fine-tune; ưu tiên phát triển sản phẩm được cập nhật tại Spec 012 ở trên.

**Lịch sử đợt 6:** hoàn thành cục bộ **17/33 task**, còn 16. T023 tách schema discovery khỏi khả năng runtime, bổ sung status/checkedAt/evidence theo operation và refresh trước synthesis. Health tốt không biến image-edit 503/404 thành ready; snapshot execution hết hạn sau 5 phút và không tự probe. **77/77 scoped tests, 6 file; typecheck/build đạt.** [Contract capability](../../specs/012-intelligence-and-learning/capability-evidence.md), [verification](../../specs/012-intelligence-and-learning/verification.md). Các operation chưa có instrumentation giữ unknown. T021 còn mở; các gate model/human/transfer và quyền phát hành chưa được kết luận đạt. Không deploy hoặc bật lại bot.

**Cập nhật đợt 5 — T021 đang triển khai:** đính chính knowledge chỉ retire phát biểu/topic khớp, ghi bản mới và cập nhật trạng thái/chỉ mục trong cùng transaction; rejection/failure giữ bản cũ. Read projection chặn phát biểu literal đã rút qua history/summary/restart, giữ raw source và ranh giới member/admin. Bổ sung guard chống học lại nguyên cognitive mechanism đã retire và sửa liên kết supersedes thiếu successor. **80/80 scoped tests, 11 file; typecheck/build đạt.** [Chi tiết và giới hạn](../../specs/012-intelligence-and-learning/correction-retraction.md), [verification hiện hành](../../specs/012-intelligence-and-learning/verification.md). Vẫn **16/33 task hoàn tất**; T021 chưa tick do semantic retraction, context đang chạy và global provenance/transfer còn mở. Bot vẫn created/chưa chạy; không triển khai code nâng cấp lên container.

**Cập nhật sau triển khai đợt 3:** hoàn thành cục bộ **16/33 task**, còn 17. T015/T016 thêm task context theo chat/topic/người nói, tham chiếu mục tiêu/ràng buộc/câu hỏi và query rewrite trên effective context; giữ nguyên yêu cầu gốc, không loại câu dài. T019 compiler học từ nguồn/outcome hợp lệ, không lấy attempted tools hoặc câu trả lời model làm bằng chứng. **140/140 scoped tests trong 12 file; 28/28 kiểm tra lại sau sửa kiểu; typecheck/build đạt.** Xem [verification](../../specs/012-intelligence-and-learning/verification.md), [task context](../../specs/012-intelligence-and-learning/task-context.md), [admission](../../specs/012-intelligence-and-learning/learning-admission.md). T018, correction/retraction và transfer vẫn mở; chưa kết luận F6 hoặc learning quality đã khép kín. Không deploy, không chạy model thật/Telegram, không giảm gate heldout/human. Mốc T017: ưu tiên yêu cầu tương tác hiện tại, rút profile suy đoán khỏi prompt khi bị bác bỏ; chỉ lưu style lâu dài với source ID hợp lệ. 80/80 scoped tests bổ sung, typecheck/build đạt; chất lượng model/human và correction qua summary/cache vẫn chưa nghiệm thu.

**Cập nhật sau triển khai đợt 1:** WP-01/WP-02 đã hoàn thành cục bộ, T001–T003/T011–T014 (7/33 task). R1 được sửa bằng eligibility trước vector quota; R2 giữ nguyên đơn vị evidence/cognitive và bỏ clipping lần cuối; R4 thêm provenance/attribution/status có nguồn. Scoped suite mới **104/104, 11 file**, typecheck/build đạt; khác suite 104/104 của review ban đầu. Ablation cùng corpus đạt 1/5 → 5/5 component contracts, không phải điểm intelligence của bot. Xem [verification hiện hành](../../specs/012-intelligence-and-learning/verification.md). F1–F7, R3 và admission R5 vẫn có công việc; chưa deploy hoặc đạt bộ gate heldout/human. Các phát hiện bên dưới giữ bối cảnh trước sửa để truy vết.

Phạm vi: mã nguồn hiện hành của `cuc-suc-telegram-bot`, nhánh `master`, HEAD `9525030`, bao gồm các thay đổi chưa commit. Khoảng 49.3 nghìn dòng trong 128 file TypeScript nguồn; có 53 file test. Đây là rà soát kiến trúc và các đường thực thi trọng yếu, không phải chứng nhận toàn bộ codebase hay kiểm toán production. Không quy tất cả phát hiện cho diff mới.

Áp dụng `deep-study`, `deep-think`, `deep-learn-ai`, `thinking-systems`; lượt review ban đầu dùng checklist gStack review và phản biện độc lập về quyền thực thi. Đã đọc constitution, kiến trúc, báo cáo ngày 14/12 và các spec liên quan. Graph không khả dụng nên bằng chứng code dùng source/test trực tiếp. Ai-memory chưa khả dụng ở lượt review đầu, đã được đọc ở lượt hợp nhất để đối chiếu lộ trình cũ; không dùng deployment trong memory làm xác nhận hiện tại. Lượt hợp nhất áp dụng thêm `create-plan`, chỉ cập nhật báo cáo/spec/plan/tasks/evaluation/verification và liên kết tài liệu. Không đọc `.env` hay hội thoại/biometric thật, không gọi Telegram/LLM, cài package, thay config, build/deploy hoặc sửa source sản phẩm.

## 1. Những gì đã tốt hơn và giới hạn đánh giá

So với báo cáo contextual-agent ngày 14/12, source hiện tại đã có:

- Context theo phase và phạm vi tool; fallback provider giữ cùng context. Ảnh được chuẩn bị thành payload thực thay vì chỉ nhắc đường dẫn.
- Công cụ tìm media, phân giải nguồn và xuất bản tách biệt; candidate và artifact được giới hạn theo phạm vi yêu cầu.
- Kết quả tool có `success/partial/failed/denied/unknown`, có receipt; đã tách `verifiedTools` khỏi danh sách công cụ đã thử ở một số consumer.
- Số vòng tool cấu hình được, mặc định sáu vòng và một vòng tổng hợp; có chặn retry trùng trong lượt, deadline giữa các thao tác và dừng khi không tiến triển.
- Feedback được đánh giá ngữ nghĩa; causal diagnosis trong đường hội thoại dùng `applyPatches:false`. Không còn hợp lý khi mô tả đường này là tự sửa policy không cần kiểm soát.
- Strict TypeScript, Zod, SQLite tách nhóm, audit, sandbox, consent và circuit breaker tạo nền tảng hữu ích.

Những tiến bộ này có bằng chứng source và test cục bộ. Các báo cáo deployment/probe ngày 14/12 chỉ là lịch sử trong repo, không phải xác nhận runtime ngày 15/12. Chưa đo chất lượng tổng quát của model, p95 production, VRAM hay độ chính xác nhận diện khuôn mặt trong lượt rà soát này.

## 2. Phát hiện cần hành động

### F1 — P1: `delete_rule` vượt giới hạn admin qua discovery

**Bằng chứng:** [action-policy.ts](../../src/ai/action-policy.ts#L3) không có `delete_rule`; [tool-discovery.ts](../../src/ai/tool-discovery.ts#L10) dùng tập này để cấp tool cho member; [action-executor.ts](../../src/telegram/action-executor.ts#L376) thực hiện xóa mà không kiểm tra admin riêng. Schema cũng không gắn yêu cầu explicit intent cho tool này. Router ban đầu giới hạn admin, nhưng discovery mở lại đường thực thi.

**Tái hiện offline:** với `role:member`, discovery trả `delete_rule`; executor thật cùng store giả gọi `deleteGroupRule` cho một rule giả và báo đã xóa. Không sửa rule thật.

**Tác động:** thành viên trong nhóm được phép sử dụng bot có thể làm mất rule chung. Danh sách tool hiển thị không thể thay cho kiểm soát quyền tại nơi thực thi.

**Đề xuất:** vá policy thiếu ngay; kiểm tra quyền ở executor cho mọi đường vào. Sau đó thống nhất metadata quyền và phạm vi cho catalog, discovery, executor; không cần thêm framework. Test tích hợp member → discovery → execute phải xác nhận không có mutation, cùng test admin hợp lệ. Kiểm tra toàn bộ tập privileged action để tránh sửa riêng một tên rồi bỏ sót tool khác.

### F2 — P1: `.BOT` vượt chặn `.bot` trên Windows

**Bằng chứng:** [sandbox-fs.ts](../../src/security/sandbox-fs.ts#L131) trả đường dẫn lexical sau khi kiểm tra realpath; `isInternalPath` tại dòng 143 và `resolveReadableMedia` tại dòng 356 so sánh `.bot` phân biệt hoa/thường. Filesystem Windows hiện tại coi `.BOT` và `.bot` là cùng thư mục. Luồng `post_file` đi qua publisher và `resolveReadableFile` nên kiểm tra này bảo vệ trực tiếp dữ liệu nội bộ.

**Tái hiện filesystem thật, dữ liệu giả:** tạo `.bot/synthetic.txt` trong thư mục tạm mới. `resolveReadableFile('.bot/synthetic.txt')` bị chặn; `resolveReadableFile('.BOT/synthetic.txt')` được chấp nhận. Không mở hay phát tán file nội bộ thật. Thư mục tạm nhỏ được giữ lại, không xóa dữ liệu người dùng.

**Tác động:** có thể chia sẻ metadata hoặc dữ liệu nhóm khác nếu biết đường dẫn và bot có quyền gửi file. Việc vẫn nằm trong `SANDBOX_ROOT` không đủ để bảo vệ vùng nội bộ bên trong sandbox. Alias/junction nằm trong sandbox là nhánh cùng cấu trúc cần test thêm, chưa tái hiện ở lượt này.

**Đề xuất:** kiểm tra containment của vùng nội bộ trên đường dẫn canonical, xử lý case theo filesystem Windows, và canonical parent khi ghi file chưa tồn tại. Dùng chung guard cho read/list/write/media. Gate gồm chữ hoa/thường, đường dẫn tuyệt đối, junction nội bộ, sibling có tiền tố gần giống và file mới.

### F3 — P1: dữ liệu member có thể ghi đè kho `shared`

**Bằng chứng:** [analytics-actions.ts](../../src/telegram/actions/analytics-actions.ts#L468) nhận `ingest_observation` mà không kiểm tra quyền theo scope; helper tại dòng 112 gắn `validated:true`. `evaluate_predictions` có `actualMetrics` tại dòng 549 cũng ghi qua helper này. [domain-registry.ts](../../src/storage/domain-registry.ts#L402) đặt shared domain trong một SQLite chung; UPSERT tại dòng 713 ghi đè theo domain/entity/date. Tạo shared manifest có owner gate nhưng ghi vào manifest có sẵn không có gate tương đương.

**Tái hiện handler offline:** context member, manifest `scope:shared`, số liệu giả đúng schema → registry mock nhận `upsertObservation` với `validated:true`. Source xác nhận store shared được nhiều nhóm dùng; không ghi database thật.

**Tác động:** thay đổi số liệu dùng chung từ một nhóm có thể làm lệch phân tích ở nhóm khác. Nếu bản ghi mới không gửi URL, UPSERT còn giữ `source_url` cũ, khiến nguồn cũ có thể bị gắn với số liệu mới. Zod ở đây chứng minh đúng hình dạng, không chứng minh đúng nguồn hay đúng sự thật.

**Đề xuất:** trước mắt chặn shared write từ actor không được phép, bao gồm đường ghi gián tiếp khi đánh giá prediction. Tách quyền gửi dữ liệu đề xuất khỏi quyền công bố dữ liệu shared; collector/owner được xác thực và provenance phải đi cùng giá trị. Chưa cần migration để đóng lỗ quyền. Nếu cần staging/trạng thái provenance mới thì thiết kế và phê duyệt DB riêng.

### F4 — P2: vòng tổng hợp cuối bỏ qua verifier

**Bằng chứng:** [ai-query-pipeline.ts](../../src/telegram/ai-query-pipeline.ts#L785) chuyển sang `final` khi hết vòng/budget; điều kiện tại dòng 817 không gọi `verifyBeforeSend` trong phase này. Câu trả lời vẫn được gửi ở dòng 981. Guard trong [causal-engine.ts](../../src/ai/causal-engine.ts#L242) có thể phát hiện khẳng định chắc thắng trong domain ngẫu nhiên độc lập, nhưng không được chạy lại trên câu trả lời cuối.

**Tái hiện pipeline thật với adapter giả:** `aiMaxToolRounds=1`, domain giả `iid_random`, model trả cùng câu bị cấm ở hai lượt. Phase đi qua `assessment → initial → final`; verifier chạy một lần, từ chối bản đầu, nhưng bản cuối giống hệt vẫn được gửi vào fake delivery.

**Đề xuất:** mọi output đi ra phải qua một final validation độc lập với quyền gọi tool. Hết budget thì trả trạng thái chưa hoàn tất hoặc fallback an toàn nếu vẫn vi phạm; không mở lại tool và không lặp model vô hạn. Đừng khôi phục việc biến mọi bài học thành luật bắt buộc: giữ semantic lesson advisory, chỉ enforce invariant sản phẩm đã xác định.

### F5 — P2: một lỗi delivery tạo hai metric trái ngược

**Bằng chứng:** [ai-query-pipeline.ts](../../src/telegram/ai-query-pipeline.ts#L957) ghi `ok:true` trước `sendLongReply`; catch tại dòng 1236 ghi thêm `ok:false`, `durationMs:0`. [metrics-store.ts](../../src/security/metrics-store.ts#L111) tăng tổng lượt cho mỗi sample, không hợp nhất theo turn ID.

**Tái hiện:** fake Telegram send đầu tiên ném lỗi, lần gửi thông báo lỗi thành công. Một request tạo samples `[ok:true, ok:false]`; sample lỗi có latency bằng 0.

**Tác động:** tỷ lệ thành công, số lượt và latency bị lệch. Tool failure cũng có thể tồn tại bên cạnh `ok:true`, nên chỉ số này hiện không nên được diễn giải là hoàn tất yêu cầu người dùng.

**Đề xuất:** ghi đúng một terminal outcome cho mỗi turn sau delivery, giữ duration thực ở mọi đường lỗi. Tách model generation, tool execution, task completion và delivery; đo queue wait riêng. Nếu cần mở rộng persistence/trace schema, làm thành thay đổi được phê duyệt thay vì sửa ngầm trong refactor.

### F6 — P2: thông báo lỗi có thể trở thành tri thức tái sử dụng

**Bằng chứng:** [ai-query-pipeline.ts](../../src/telegram/ai-query-pipeline.ts#L1198) truyền `executedTools` vào compiler, không truyền kết quả từng tool hoặc outcome cuối. [cognitive-compiler.ts](../../src/ai/cognitive-compiler.ts#L190) xem đã gọi analytical tool là tín hiệu đủ; fallback tại dòng 544 lấy trực tiếp câu trả lời làm `coreMechanism`. [cognitive-rag.ts](../../src/ai/cognitive-rag.ts#L313) ghi `applied` ngay khi đóng gói prompt, còn [cognitive-asset-store.ts](../../src/storage/cognitive-asset-store.ts#L915) chuyển candidate thành active khi nhận sự kiện đó.

**Tái hiện compiler thật với store giả:** câu trả lời chỉ nói mọi nguồn truy xuất thất bại, dài hơn 120 ký tự, kèm `executedTools:['web_search']` → `eligible:true`; khi không có compiler LLM, `compileTurn` tạo candidate chứa nguyên thông báo thất bại trong `coreMechanism`. Đây là chứng minh đường admission/fallback, không phải bằng chứng kho tri thức production đã nhiễm toàn bộ.

**Đề xuất:** log thất bại vẫn giữ để chẩn đoán; chỉ compile tri thức khi có evidence/outcome phù hợp. Với nhiệm vụ trả lời thuần không dùng tool, cần tiêu chí evidence riêng, không cấm đồng loạt. Tách `retrieved`, `included_in_prompt`, `used`, `helped/validated`; chưa tăng độ tin cậy chỉ vì đã được đưa vào prompt. Dùng kết quả theo asset ID thay vì chỉ tên tool khi gán công. Pipeline hiện đã yêu cầu feedback rõ ràng cho helped: giữ cải tiến đó.

### F7 — P2: ngân sách model không tính các lần tải đang diễn ra

**Bằng chứng:** [local-ml-coordinator.ts](../../src/ai/local-ml-coordinator.ts#L59) chỉ tính engine `isReady()` trong projected usage; không reserve RAM/model slot trong lúc loading và không điều chỉnh lại ở `release`. Cho phép burst khi model đang bận là hành vi có chủ ý, nhưng probe dưới đây không cần tình huống đó.

**Tái hiện offline bằng hai engine giả:** cấu hình một model/600 MB, hai lần cold-load đồng thời, mỗi engine 400 MB → sau khi cả hai hoàn tất và không còn active operation, snapshot vẫn có hai model/800 MB, không có eviction.

**Đề xuất:** bổ sung reservation cho trạng thái loading và tuần tự hóa admission/eviction; xác định rõ hard cap, burst cap và thời điểm hạ về budget. Test cold-load đồng thời, load thất bại, eviction đụng acquire và warmup ngoài lease. Không chỉ tăng giới hạn RAM để che race.

## 3. Điểm chưa đủ bằng chứng để kết luận sự cố

- **SSRF:** `safeExternalFetch` kiểm tra DNS rồi gọi fetch theo hostname, chưa pin địa chỉ đã kiểm tra vào transport. Đây là khoảng TOCTOU cần kiểm chứng bằng controlled transport test. Hàm thuần nhận `::ffff:7f00:1` là public, nhưng probe `assertSafePublicUrl` với default lookup trên máy này vẫn chặn URL đó sau chuẩn hóa DNS. Không được báo sai rằng URL loopback này đã vượt toàn bộ guard; chưa thực hiện network exploit.
- **Budget/độ trễ:** `turnStart` đặt sau prefetch, retrieval và semantic assessment; provider dùng timeout riêng, không nhận remaining turn budget. Queue theo chat không có depth cap. Đây là cơ chế có thể tăng tail latency, chưa đủ số liệu để gọi một bước là bottleneck production. Cần đo queue wait và từng phase trước khi tối ưu.
- **Claim kiến trúc:** tài liệu còn mô tả tự vá cấu trúc, “0ms” và số vòng cũ; source đã đổi. Constitution ban đầu giới hạn official CLI trong khi repo hiện hỗ trợ API/bridge. Cần thống nhất hợp đồng được chấp thuận trước khi làm gate phát hành; không tự thay chính sách hay quyền truy cập trong lượt review.

## 4. Mô hình hệ thống và đòn bẩy

**Luận điểm:** chất lượng agent phụ thuộc vào cách nối yêu cầu, quyền, bằng chứng, hành động và kết quả; model mạnh hơn không tự sửa các kết nối sai này.

Bối cảnh là một bot tiếp nhận nội dung nhóm, truy xuất lịch sử/media và thực hiện hành động. Mâu thuẫn hiện tại là chức năng và bộ nhớ đã tăng nhanh nhưng một số consumer vẫn đồng nhất “đã chọn/đã thử/đã trả lời” với “đã thực hiện đúng”. Câu hỏi cần giải quyết là làm sao chỉ cấp quyền cho hành động hợp lệ và chỉ học từ kết quả có bằng chứng. Câu trả lời đề xuất là một hợp đồng outcome dùng chung xuyên suốt pipeline.

Phần quyền/path/metrics là bài toán kỹ thuật có thể phân tích và tái hiện. Phần relevance, lời khen mỉa mai và tổng quát hóa bài học cần thí nghiệm trên tập giữ riêng. Nguyên tắc quyết định: bằng chứng trực tiếp trước, sau đó khả năng đảo ngược và mức đơn giản. Dùng kiểm thử giả thuyết và phân tích liên kết hệ thống; chưa có dữ liệu đủ để tuyên bố bottleneck duy nhất.

Ví dụ dễ hiểu: công cụ là người đi lấy hàng, receipt là bằng chứng đã giao, bộ nhớ là sổ kinh nghiệm. Việc viết tên người đi lấy hàng vào sổ không có nghĩa hàng đã tới; ghi lời xin lỗi vào phần hướng dẫn giao hàng cũng không tạo ra quy trình tốt. Phép ví von dừng ở đây: một receipt chỉ chứng minh delivery, chưa chứng minh nội dung đúng hoặc đúng người.

**Ranh giới:** Telegram input → context/retrieval → model/provider → policy/executor → delivery → feedback/memory. Bao gồm background compiler, shared domain data và local model cache vì chúng tác động lại lượt sau.

| Stock tích lũy | Dòng vào / dòng ra | Tín hiệu cần xem |
|---|---|---|
| Hàng đợi theo chat | Request mới / turn hoàn tất | Depth, queue age, cancellation, p95 wait |
| Context và media focus | Message/artifact mới / TTL, context limit, restart | Đúng nguồn, đúng topic, thiếu antecedent |
| KB/cognitive assets | Compiler, ingest / correction, retirement | Provenance, lifecycle, contamination, precision |
| RAM model | Loading / eviction, dispose | Reserved + resident, peak RSS, load failures |
| Outcome history | Execution/delivery/feedback / retention | Một turn một outcome, receipt, uncertainty |

**Vòng khuếch đại cần chặn:** câu trả lời thất bại → candidate tri thức → được retrieve/đánh dấu applied → active → có thêm cơ hội xuất hiện. Độ trễ nằm ở lượt truy xuất và phản hồi sau. Source và probe xác nhận các mắt xích có thể xảy ra; chưa đo tần suất vòng này trong production, nên không gán một archetype tái diễn như sự thật đã chứng minh.

**Vòng cân bằng đề xuất:** yêu cầu → kiểm tra quyền → thực thi → kiểm chứng outcome → tiếp tục trong budget hoặc kết thúc trung thực → chỉ cập nhật tri thức khi đủ evidence. Unknown giữ trung tính. Retry dùng trạng thái đã thử và receipt để tránh gửi lặp.

Đòn bẩy cao nhất là quy tắc và luồng thông tin: action authorization và outcome contract. Sau đó mới là vòng học, admission tài nguyên, cuối cùng mới chỉnh top-k/token/timeouts. Tác dụng phụ cần theo dõi: khóa quyền quá rộng làm mất tính năng member hợp lệ; gate học quá chặt giảm recall; reservation gây chờ model. Test hành vi hợp lệ cùng với negative case để phát hiện những ảnh hưởng đó.

## 5. Chiến lược AI, dữ liệu và đánh giá

**Tier đề xuất:** structured output + retrieval + tool contracts với provider hiện tại. Chưa chọn LoRA, QLoRA, DPO hay full fine-tuning: lỗi quyền, đường dẫn, receipt và admission không nằm ở trọng số model.

Không cần thêm VRAM huấn luyện cho giai đoạn sửa này. Source đăng ký RAM ước lượng: embedder 150 MB, Whisper 500 MB, FaceID antelopev2 400 MB; tổng 1.050 MB so với default coordinator 900 MB/hai model. Đây là trọng số khai báo, không phải RSS thực đo, và không thể cộng trực tiếp thành dự toán RAM toàn tiến trình. Inference local dùng ONNX CPU; kích thước/model/VRAM phía provider, dataset huấn luyện và SLO production chưa được xác nhận. Đo runtime trước khi chọn stack serving mới.

`eval-rag.ts` và `eval-cognitive.ts` là baseline chức năng hữu ích với seed/golden cases viết tay. Chúng không thay thế một tập hội thoại độc lập có nhãn và không tự chứng minh năng lực vision/model end-to-end. Không chạy hai script này trong lượt review vì warmup có thể tải model; không chạy lại các probe live trong spec.

**Eval contract hiện hành:** 120 task/hội thoại độc lập, 80 development và 40 giữ riêng, thay đề xuất lịch sử 60/40/20. Dataset chưa được tạo hoặc chạy. Bao gồm tiếng Việt có/không dấu, câu tiếp nối, tương tác, phân tích/đề xuất khác cơ chế, learning transfer, phản ví dụ, correction, quyền/scope, provider lỗi, delivery partial và restart. Chia theo toàn bộ family/source/time; không chia từng message ngẫu nhiên, không đưa summary sinh sau hay bài học của đáp án heldout vào index. Có thể bắt đầu 12 family development để sửa lỗi rõ trước. Xem [evaluation contract](../../specs/012-intelligence-and-learning/evaluation.md).

Baseline gồm: lexical retrieval; hybrid hiện tại; hybrid cộng source expansion/evidence packing. Chỉ thử reranker/model khác sau các bước này, giữ cùng snapshot, budget và tool availability. Chưa cần cài dependency. Mỗi lần đổi một giả thuyết và giữ các điều kiện còn lại cố định.

Metric chính là task completion có evidence đúng; báo thêm evidence recall@k/precision, groundedness, đúng người/nhóm/ảnh, unauthorized effects, duplicate delivery, false-success, số lượt model, token/chi phí trên task hoàn tất và p50/p95 latency gồm queue. Không loại failure ra khỏi mẫu; model judge chỉ hỗ trợ nhãn, không tự cấp chứng nhận.

Gate theo SC-001…SC-006 của Spec 012: deterministic fixtures đều đạt; failed/unknown không promote tri thức nhưng evidence hợp lệ vẫn học được; ≥90% reference/constraint correctness trên contextual heldout subset đã định nghĩa; ≥60% thắng trong blind comparison không hòa và không factual/scope regression; positive transfer mà không tăng misuse; báo p50/p95/token/cost. p95 tăng >20% cần chấp nhận lợi ích chất lượng đo được. Mốc ≥95% task completion ở đề xuất cũ không phải gate chung mới và không cùng metric với contextual correctness. Luôn báo mẫu số, failure, ties và bất định; chưa có kết quả chứng minh các gate này đạt.

## 6. Trình tự triển khai đề xuất

| Tuyến | Gói thay đổi | Gate hoàn tất | Giới hạn |
|---|---|---|---|
| Sản phẩm 1 | WP-01/02: baseline, test drift, eligibility và evidence packing R1/R2/R4 | Eligible ninth candidate; source/correction/boundary không bị cắt; replay trước/sau | Bắt đầu tập development nhỏ, không đợi dataset hoàn hảo |
| Sản phẩm 2 | WP-03: task context, R3, tương tác và phân tích đa dạng | Đúng tham chiếu/ràng buộc; preference mới được ưu tiên; human review | Không thêm planner bắt buộc cho mọi tin nhắn |
| Sản phẩm 3 | WP-04: F6/R5, admission, attribution, correction, transfer | Failure không thành fact; inclusion không promote; useful learning và counterexample | Phụ thuộc outcome WP-07; shared policy theo WP-06 |
| Sản phẩm 4 | WP-05/09: capabilities, expansion, nguồn/media, đánh giá nâng cấp | Nguồn mở lại được; capability có evidence; SC-001…SC-006 | Reranker/model/fine-tune là quyết định sau đo |
| Gate quyền | WP-06: F1–F3 | Member/admin/owner matrix, canonical Windows paths, shared write | Thay auth/policy cần phê duyệt; không chặn thử nghiệm intelligence offline |
| Gate kết quả | WP-07: F4–F5 | Final verifier; một terminal outcome; duration/receipts đúng | Không mở tool ở final hay lặp model vô hạn |
| Vận hành | WP-08: F7, queue/budget, safe-fetch verification | Loading reservations, failure cleanup, p50/p95 và transport test | Không nâng cap che race; SSRF chưa là exploit đã chứng minh |

Tái dùng `.specify/` và living change [Spec 012](../../specs/012-intelligence-and-learning/spec.md): plan → tasks → implementation → convergence. Kế hoạch/backlog đã được lập; đợt 1 WP-01/WP-02 đã triển khai cục bộ, các gói còn lại theo verification. Không bootstrap lại hoặc viết lại hành vi lịch sử. Thay auth/persistence/provider policy cần quyết định riêng; không refactor toàn bộ orchestration cùng gói sửa.

**Câu hỏi kiểm chứng thiết kế:**

1. Member khám phá một tool thay vì được router chọn sẵn có làm thay đổi quyền của họ không?
2. Hai spelling/junction cùng trỏ tới `.bot` có luôn nhận cùng quyết định chặn không?
3. Observation đúng schema nhưng không có nguồn đáng tin được phép ảnh hưởng những nhóm nào?
4. Tool đã thử, tool thành công, tin đã gửi và yêu cầu hoàn tất khác nhau ở evidence nào?
5. Hết budget hoặc mọi nguồn thất bại thì hệ thống giữ gì để chẩn đoán, và tuyệt đối không học gì thành sự thật?

**Lát cắt sản phẩm đầu tiên:** baseline + regression R1/R2 và sửa eligibility/evidence packing, so replay nhỏ trước/sau. **Bài thử gate quyền:** member gọi discovery để xin `delete_rule`, rồi xóa rule giả; discovery không cấp, executor direct vẫn chặn, store không đổi, audit denied, admin hợp lệ vẫn chạy. Hai loại việc có mục đích khác nhau và đều nằm trong kế hoạch.

## 7. Kết quả xác minh của lượt review

- `npm run typecheck`: **PASS**, exit code 0.
- `npm test -- tests/e2e-ai-pipeline.test.ts tests/action-authorization.test.ts tests/media-request-contract.test.ts tests/media-retrieval.test.ts tests/message-delivery.test.ts tests/turn-assessment.test.ts tests/openai-chat-provider.test.ts tests/v15-living-cognitive-graph.test.ts tests/v11-wave1-hardening.test.ts --maxWorkers=2`: **9 file, 104 test PASS**, runner báo 18.00 giây. Đây là scoped suite, không phải full suite.
- Probe bổ sung: unauthorized rule deletion và shared observation write dùng module thật với persistence giả; Windows internal-path case dùng filesystem thật và file giả; final-verifier/delivery dùng pipeline thật và provider/Telegram giả; compiler dùng module thật với store giả; concurrent model loading dùng coordinator thật và engine giả. Các kết quả được mô tả tại F1–F7.
- Không chạy build ghi `dist`, full test suite, thử tải model, network exploit, live Telegram, external LLM, hay kiểm tra deployment hiện hành. Test đạt không phủ định các lỗi mới tái hiện, cũng không chứng nhận sẵn sàng production.

**Trạng thái review: DONE_WITH_CONCERNS.** Đã hoàn tất đánh giá và đề xuất; các lỗi được báo cáo vẫn chưa được sửa trong source.

## 8. Tổng hợp trí tuệ, con người và kho tri thức

**RAG đã ổn chưa?** Có nền tảng thực sự và nhiều sửa đã có bằng chứng; chưa đủ để kết luận đã đáp ứng chất lượng yêu cầu. Các lỗi cụ thể R1/R2/R5 ảnh hưởng trực tiếp việc tìm, giữ và học bằng chứng. Không có cơ sở chấm một điểm intelligence tổng quát từ số lượng module hoặc test pass.

| Năng lực | Nền tảng đang có | Nâng cấp ưu tiên và cách chứng minh |
|---|---|---|
| Hiểu người và công việc | Reply/thread, semantic assessment, image focus | Task context giữ mục tiêu, người/đối tượng, lựa chọn, chi phí, nguồn và việc còn thiếu; thử câu tiếp nối qua người/topic khác, stop và restart |
| Tư duy và phân tích | Reasoning tier, ReAct, deterministic compute, cognitive lessons | So sánh cơ chế/đánh đổi, phản ví dụ, điều kiện đảo kết luận; phân biệt sự thật/giả định/chưa biết; phép tính có đơn vị/cửa sổ thời gian |
| Tương tác phù hợp | Profile, cách xưng hô, tone, độ dài, feedback | Yêu cầu hiện tại thắng profile suy luận; sửa hiểu nhầm, bất đồng có lý do, hỗ trợ phù hợp; không hỏi lại điều đã có hoặc gán personality label |
| Đa dạng hữu ích | Model sinh ngôn ngữ và ý tưởng | Đa dạng cách giải/biểu đạt theo tình huống; factual accuracy ổn định; không đo bằng randomness hay tăng temperature |
| Truy xuất kiến thức | FTS5 + vector + RRF, KB/history/docs/decision/media | Eligibility trước quota, structured query, source expansion, provenance, dedupe và whole-unit packing |
| Học qua thời gian | Corrections, assets, consolidation, long-term stores | Admission có outcome; phân biệt inclusion/use/helped; kiểm positive transfer và correct non-use, không tự tin hơn vì lặp lại cùng bài học |

### RAG: phát hiện và độ chắc chắn

| ID | Bằng chứng trong lượt review | Gói xử lý |
|---|---|---|
| R1 | Real HybridRagIndex + SQLite/vector giả: 8 closed decisions chiếm top vector slots làm open decision thứ 9 biến mất; mở top item thì có hit | WP-02/T011: eligibility hoặc bounded refill trước khi hết quota |
| R2 | Probe prompt builder: clipping 950/1100 ký tự làm mất source/boundary ở cuối; retrieval đã rút ngắn nhiều tầng | WP-02/T013: một budget, evidence units nguyên điều kiện |
| R3 | Query heuristic không rewrite câu chọn phương án thứ hai với ngân sách; câu >160 ký tự bỏ qua; chưa chứng minh final answer chắc chắn sai | WP-03/T016: effective context, original request và refs |
| R4 | Auto-RAG formatter chỉ đưa nhãn/ngày/text, thiếu hit ID/document source ref; provenance vẫn có ở đường/store khác | WP-02/T012: nguồn mở lại được, không tuyên bố cả hệ thống thiếu provenance |
| R5 | Compiler fallback dùng câu trả lời nguồn thất bại làm candidate; inclusion có thể activate (F6) | WP-04/T019–T022: outcome-aware learning và lifecycle |

Suite intelligence đã chạy trong lượt đánh giá: **32 pass / 3 fail / 35 test / 7 file**, 7.60 giây. Ba điểm lỗi đã thấy: heading cũ ở `v13-cognitive-os:210`; kỳ vọng không có observation ở `member-intelligence:408` dù handler đã trả denied; kỳ vọng `search_photos` gửi ảnh ở `rag-v9-learning:240` dù alias hiện chỉ retrieve. Cần sửa test theo hành vi và chạy phần assertion chưa tới; không phục hồi hành vi cũ cho test xanh. Lượt hợp nhất tài liệu không chạy lại suite này.

### Tổ chức tri thức và vòng học đề xuất

Năm nhóm **logic**, không phải năm database mới: working context (việc đang làm); episodic (đã xảy ra và kết quả); semantic (facts/tài liệu có nguồn); procedural (cách làm cùng điều kiện/phản ví dụ); preferences (cách tương tác có scope và quyền sửa). Dùng store hiện có, tách trạng thái inferred/candidate/validated và nguồn khi chúng biểu đạt được; persistence mới phải thiết kế riêng.

Luồng: capture → classify → candidate → evidence/conflict/scope checks → validate → promote → reevaluate/retire. Giữ failure để chẩn đoán, không nâng thành sự thật. Correction phải vô hiệu hóa đúng claim và tránh summary cũ hồi sinh điều đã rút. Hai helped events hoặc lời khen không tự chứng minh transfer/generalization; global promotion cần provenance và scope policy. Xóa tên khỏi một đoạn không tự bảo đảm có thể chia sẻ nó.

Đây là học qua ngữ cảnh và bộ nhớ ngoài; chưa phải thay trọng số model. Chỉ cân nhắc LoRA/QLoRA hoặc preference training sau khi lỗi ổn định còn tồn tại với đúng evidence/tools, dataset sạch và ngân sách phù hợp. Không cần thêm training VRAM cho các gói đầu.

## 9. Đối chiếu các tổng hợp trước và trạng thái kế thừa

| Nguồn | Đã có bằng chứng / giữ nguyên lịch sử | Phần đưa vào kế hoạch mới |
|---|---|---|
| [Contextual-agent review](2026-12-14-contextual-agent-review.md) | Spec 005 đã bổ sung context/tool scope/vision/outcomes; không còn là toàn bộ đề xuất chưa làm | Task continuity và contextual evaluation WP-03; completion/learning WP-04/07 |
| [Media incident](2026-12-14-face-photo-retrieval-incident.md) + [media design](2026-12-14-media-request-contract-proposal.md) | Spec 006 tách search/publish và subject/sender; Spec 007 giữ focused output; probes không chứng minh mọi nhận diện/model edit thành công | Artifact lineage/restart/capability WP-05; giữ consent/scope regression |
| [Tools/RAG roadmap](2026-12-14-tools-rag-roadmap.md) | Spec 008 đã có roster/send_messages; capability/context expansion và RAG rộng vẫn là đề xuất | WP-02/03/05; trace/outcome WP-07; benchmark WP-09 |
| Specs [003](../../specs/003-react-tool-scope/verification.md) / [004](../../specs/004-temporary-group-disable/verification.md) | Tool scope/explicit intent và group-disable có verification lịch sử; không suy group hiện tại đang disabled | Bảo toàn authorization và disable semantics; F1/F2/F3 vẫn cần đóng |
| Specs [009](../../specs/009-analysis-outcomes/verification.md) / [010](../../specs/010-context-and-item-statistics/verification.md) | Typed analysis results, web cooldown, semantic lesson selection, calendar statistics và advisory feedback đã có | Final outcome/admission chưa khép hết; F4/F5/F6 và WP-03/04/07 |
| Spec [011](../../specs/011-web-source-recovery/verification.md) | Recovery có giới hạn trên 404/410, fetch trước cite; không vượt challenge | Giữ behavior; multi-source/capability WP-05, controlled SSRF check WP-08 |

Những phần **chưa xác minh hoặc có điều kiện** được giữ trong backlog: DNS TOCTOU, p95/queue thực tế, model/provider capacity, image-edit availability, persistent task/artifact recovery, additional search provider, reranker/embedding/model mới và policy constitution. Không gắn trạng thái “đã sửa” cho chúng.

**Kết quả lượt hợp nhất:** báo cáo, ưu tiên và kế hoạch đã đồng bộ; 9 work packages/33 implementation tasks có dependency, acceptance, approval boundaries và rollback. [Verification của tài liệu](../../specs/012-intelligence-and-learning/verification.md) phân biệt kiểm tra tài liệu hiện tại với kết quả source/probe lịch sử. Source, package, database và runtime chưa được nâng cấp bởi lượt lập kế hoạch này.
