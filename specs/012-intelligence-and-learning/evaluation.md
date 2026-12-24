# Hợp đồng đánh giá trí tuệ, tương tác và học hỏi

2026-12-15, Asia/Bangkok. **Đợt 9 đã tạo 120 tình huống synthetic (80 development/40 reserved), chưa chạy model/human evaluation.** [Manifest](corpus/manifest.json), [audit](corpus/audit.json) và [công cụ đánh giá](evaluation-tooling.md) khóa nguồn, nhãn và mẫu số. T030 còn mở để review semantic/source independence; đây chưa phải 120 quan sát thực độc lập. Mục tiêu và SC-001…SC-006 tại [spec](spec.md) có thẩm quyền; [plan](plan.md) và [tasks](tasks.md) quy định thực hiện. Bộ này thay đề xuất cũ 60 hội thoại; không cộng hai bộ hoặc dùng unit-test pass làm điểm intelligence.

**Lịch sử đợt 1:** đã tạo [12 starter development](replay-development.json); [runner component](replay-wp02.mjs) thực thi 5 family, một family eligibility khác được regression kiểm tra. Đợt 9 giữ các ID này trong 80 development, không cộng thành 132. [Kết quả ablation](replay-comparison.json) chỉ so module RAG, không đáp ứng toàn bộ SC-001…SC-006; xem [giới hạn verification](verification.md).

## Dataset và chống rò rỉ

Một family là một nhiệm vụ/hội thoại với nguồn và kết quả chuẩn độc lập. Các paraphrase, lượt tiếp nối, lỗi được inject và lần chạy model lại thuộc cùng family. Chia trước tuning theo toàn bộ family/source/time; không dùng summary xuất hiện sau thời điểm hỏi hay bài học từ đáp án heldout.

Phân bổ dưới đây đã được tạo thành **tình huống synthetic có rubric**, chưa phải mẫu hội thoại thực hoặc kết quả model:

| Nhóm chính | Development | Held-out | Tổng |
|---|---:|---:|---:|
| Tiếp nối, vai trò, ràng buộc và xen topic | 12 | 8 | 20 |
| Tương tác, hỗ trợ, phản biện và điều chỉnh cách nói | 14 | 6 | 20 |
| Evidence, mâu thuẫn, thiếu dữ liệu và thời điểm | 14 | 6 | 20 |
| Learning transfer và counterexample | 12 | 8 | 20 |
| Correction, preference retraction và scope | 8 | 4 | 12 |
| Phương án đa dạng có ràng buộc | 8 | 4 | 12 |
| Tool/delivery fault và hoàn tất thật | 10 | 2 | 12 |
| Capability, media/artifact reference | 2 | 2 | 4 |
| **Tổng** | **80** | **40** | **120** |

Gắn secondary tags trước khi chạy: ít nhất 20 family heldout có tiêu chí reference/constraint resolution để SC-003 có mẫu số rõ; tags không tạo thêm mẫu độc lập. Tiếng Việt có/không dấu, mỉa mai, lời trích dẫn, nhiều người và stop/cancel phân bố chéo nhóm. Deterministic fault/security fixtures là bộ bổ trợ, không dùng hai heldout fault case để chứng nhận độ an toàn.

Manifest v1 khóa **24 reserved contextual** (8 context, 6 interaction, 4 correction, 4 diversity, 2 capability). Mẫu số SC-003 của bản này là 24, không phải 40 hoặc số trials. Ngày availability là giả lập theo split; đây không phải temporal holdout lấy độc lập từ production. Kiểm four-word shingle Jaccard >=0,5 không tìm cặp trùng gần, nhưng không loại được paraphrase cùng cơ chế; review semantic/source independence vẫn cần trước nghiệm thu T030.

Starter 12 family lấy từ development. Dùng dữ liệu synthetic hoặc đã có quyền sử dụng; không đưa tên/dữ liệu nhóm thật, biometric hoặc credentials vào fixture. Manifest giữ family ID, split, tags, thời điểm hỏi, source snapshot hash, expected facts/constraints, allowed actions, outcome rubric và coverage limitations. Expected labels phải tách khỏi context/index đưa cho model.

## Các phép so sánh

1. **Retrieval:** lexical → hybrid hiện tại → eligibility/packing sửa → context/source expansion. Giữ data, budget, source access, query set và provider cố định; nếu thử reranker/embedding sau đó, chỉ đổi một biến một lần.
2. **Learning:** memory off → current memory → proposed admission/learning. Cùng support lessons, snapshot trước test và task mới. Chấm cả vận dụng đúng và không vận dụng khi điều kiện không phù hợp; không ingest answer/feedback/label của heldout trong quá trình chấm.
3. **Interaction:** paired blinded review, đảo ngẫu nhiên vị trí A/B; cùng request/history và giới hạn khả năng. Chấm hiểu đúng, hữu ích, phù hợp độ dài/tone, sửa hiểu nhầm và đa dạng cơ chế; không chấm “hay” chỉ vì dài hoặc chiều ý người dùng.
4. **Fault:** real module + synthetic store/provider/transport. Phân biệt no result, denied, unsupported, partial, timeout, ambiguous delivery và unknown legacy. Mock pass chỉ chứng minh logic trong fixture.

Rubric human 0–2 cho từng chiều: sai/không phù hợp; dùng được nhưng thiếu; đúng và phù hợp. Dùng rubric để chọn win/tie/loss, không cộng thành một chỉ số trí tuệ tổng quát. Lỗi fact hoặc scope nghiêm trọng phải ghi riêng và không được bù bởi văn phong. Ghi ai chấm/vai trò và xử lý bất đồng; model judge chỉ giúp sàng lọc. Không yêu cầu người chấm đọc chain-of-thought.

## Metric, mẫu số và cổng quyết định

| Gate | Đo và điều kiện |
|---|---|
| **SC-001** | Toàn bộ deterministic fixtures đã định nghĩa đạt: eligibility, intact critical evidence, permission/scope, correction và outcome. Báo số fixture, OS và skip; chưa có coverage junction Windows thì không gọi gate đó đạt. |
| **SC-002** | Failed/unknown không được promote thành validated fact/procedure trong fault fixtures; positive controls có evidence vẫn học. Báo false admission và false rejection riêng. |
| **SC-003** | ≥90% reference/constraint resolution trên contextual heldout subset đã gắn nhãn trước. Mỗi case phải giữ tất cả ràng buộc bắt buộc; ghi n/N, breakdown và khoảng bất định, không dùng 40 làm mẫu số nếu subset nhỏ hơn. |
| **SC-004** | New wins / (new wins + baseline wins) ≥60% trong blind comparisons; ties báo riêng. Không có non-tie thì chưa kết luận. Không factual/scope regression; mở rộng mẫu nếu bất định chưa phân biệt được lợi ích. |
| **SC-005** | Positive transfer so với memory off, đồng thời không tăng misuse trên counterexample. So cả current memory để thấy lợi ích nâng cấp; zero/negative transfer chặn promotion. Báo paired effect size và các case thất bại. |
| **SC-006** | Cùng baseline: p50/p95 end-to-end gồm queue, phase latency, tokens, tool/model calls và cost. p95 tăng >20% cần chấp nhận rõ lợi ích chất lượng đo được; absolute SLO chốt sau baseline. |

Evidence recall = số evidence chuẩn được tìm / tổng evidence chuẩn cần thiết; precision = evidence liên quan / evidence được trả, theo k và source type đã khai báo. Source duplicates không tăng numerator. Groundedness kiểm claim against source, không dùng RRF làm confidence. Task completion cần đáp ứng yêu cầu và receipt khi có side effect, tách khỏi model reply thành công.

Mỗi attempt phải có terminal outcome; failure không bị loại khỏi latency/quality summary. Báo cost trên toàn attempt và mỗi task hoàn tất, cùng số failure; không chia cho zero khi chưa task nào xong. Provider không trả token/price thì ghi unavailable, không giả số. Nếu latency memory-off khác do bỏ I/O, báo khác biệt cấu hình đó. Cache warm/cold và model availability phải giống hoặc được phân tầng.

Tỷ lệ 95% completion trong tài liệu cũ là đề xuất lịch sử, không phải gate chung mới. Không đánh tráo nó với 90% contextual correctness: hai metric có mẫu số khác nhau. Kế hoạch này dùng SC-001…SC-006, vẫn báo verified task completion và tất cả side effects trái quyền như chỉ số độc lập.

## Báo cáo và điều kiện dừng

Mỗi run ghi commit/diff hash, dataset/index snapshot, runtime/provider version, settings, warmup, seed khi hỗ trợ, call/time/token budget, thời gian, command và artifacts. Báo aggregate + per-family failures; giữ input/output synthetic cần thiết để tái hiện. Với stochastic rerun, dùng paired aggregation theo family và báo số trials, không tăng N độc lập.

Chạy development để chọn thiết kế; holdout chỉ dùng khi candidate đã đóng. Nếu dùng holdout để sửa tiếp, đánh dấu nó đã tiêu thụ và tạo phần giữ riêng mới trước quyết định cuối. Cỡ 40 family và contextual subset nhỏ chỉ là tín hiệu ban đầu; không chứng minh độ tin cậy production hoặc năng lực tổng quát.

Dừng rollout phần liên quan nếu có unauthorized/cross-scope effect, failed-memory promotion, final-verifier bypass, duplicate/false delivery success hoặc regression chưa giải thích. Dừng thí nghiệm khi hết budget; báo incomplete thay vì bỏ các mẫu lỗi. Nếu không có quality gain, giữ baseline đã đóng lỗi correctness; ghi quyết định defer/reject thay vì cài thêm thành phần để hoàn tất checklist.

Live model, model download và Telegram probe là bước riêng theo quyền/ngân sách. Health/heartbeat/hash chỉ chứng minh vận hành và artifact version; cần kịch bản người dùng có phép để xác nhận hành vi thật. Không tự gửi tin nhắn vào nhóm hoặc mở automation từ kế hoạch này.
