# Công cụ đánh giá — đợt 9

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](code-wave14.md).

Ngày: 2026-12-15, Asia/Bangkok. Phạm vi T030 và nền tảng T018/T031. Đây là công cụ offline, chưa là kết quả chấm trí tuệ.

## Bối cảnh và mục tiêu

Đợt 8 có 18 task hoàn tất. Có sẵn 12 starter development và bản nháp 68 development/40 heldout. Cần chuyển chúng thành bộ dữ liệu có phiên bản, kiểm tra nguồn/thời điểm, tách nhãn khỏi input và chuẩn bị so sánh ẩn danh. Không thay provider, prompt sản phẩm, trọng số, policy hoặc dữ liệu bot trong đợt này.

## Thiết kế

- Giữ định danh DEV-001…012 của starter. Bổ sung DEV-013…080 và HOLD-001…040. Mỗi family có request, nguồn synthetic, thời điểm khả dụng và danh sách hành động được phép **trong mô phỏng**. Các trường này không cấp quyền gọi công cụ thật.
- Input và rubric nằm trong các file riêng. Export model chỉ đọc schema input nghiêm ngặt, chỉ đưa nguồn đã tồn tại tại thời điểm hỏi. Nhãn required/prohibited, primary category và contextual subset nằm bên evaluator. Không dùng đầu ra expected để dựng input.
- Manifest khóa SHA-256 của từng file, phiên bản, source lineage, split và số lượng theo nhóm. Việc build không tự ghi đè bản đã khóa. Audit kiểm family/source trùng, near-duplicate bằng lexical shingles và future-source exclusions; báo rõ semantic independence chưa được máy chứng minh.
- Import kết quả baseline/candidate với cùng corpus, split, trials và điều kiện thí nghiệm. Mỗi attempt phải có terminal status, kể cả lỗi hoặc hết ngân sách. Thiếu attempt là incomplete, không bỏ khỏi mẫu số.
- Tạo packet A/B từ thứ tự giả ngẫu nhiên có seed. Mapping model/phiên bản giữ ở file riêng, không xuất vào packet. Người chấm nhận request, nguồn hợp lệ, rubric và câu trả lời; không nhận chain-of-thought. Mỗi packet cần một phán quyết đã phân xử, có reviewer ID; bất đồng phải giải quyết trước khi tổng hợp.
- Tổng hợp theo family, không đếm trials như family mới. Ties tách khỏi mẫu số win rate; contextual subset khóa trước chạy. Ghi lỗi fact/scope riêng, các run lỗi vẫn thuộc latency/cost. Giá/token không biết giữ null cùng số mẫu thiếu, không gán 0.

## Đánh đổi và giới hạn

Corpus synthetic kiểm hành vi trả lời trong tình huống mô tả. Nó chưa thực thi 120 chuỗi công cụ hoặc chứng minh learning transfer; deterministic integration fixtures vẫn cần riêng. Lexical overlap không chứng minh không trùng ý. Heldout do người triển khai biên soạn và thấy trong quá trình chuẩn bị, nên là tập dành riêng nội bộ, chưa phải benchmark độc lập. Không tuning runtime theo heldout trong đợt này.

Không gọi provider thật, tải model, gửi Telegram hay bật container. Không có network adapter trong công cụ import/review. Kết quả chất lượng cần model output thật và human review; chưa được phép suy từ schema/test pass. Giữ T018/T031 mở cho đến khi có các bằng chứng đó.

## Kiểm chứng dự kiến

Focused tests cho label leakage, hash mismatch, source/time isolation, near duplicates, duplicate/missing attempts, mismatched comparisons, blinding, ties, family aggregation, incomplete reviews và unknown telemetry. Chạy audit corpus, typecheck/build, kiểm scope/hash và cập nhật báo cáo trước bàn giao.

## Sử dụng

Chạy từ repo root, sau `npm run build`. Không lệnh nào dưới đây gọi model hoặc Telegram:

```powershell
node dist/scripts/eval-intelligence.js audit specs/012-intelligence-and-learning/corpus
node dist/scripts/eval-intelligence.js export specs/012-intelligence-and-learning/corpus development development-inputs.json
node dist/scripts/eval-intelligence.js pair specs/012-intelligence-and-learning/corpus baseline-run.json candidate-run.json review-run-001
node dist/scripts/eval-intelligence.js summarize specs/012-intelligence-and-learning/corpus review-run-001/private-mapping.json judgments.json quality-report.json
```

Output phải chưa tồn tại; `pair` cần tên thư mục mới. `freeze-corpus.mjs` là công cụ biên soạn, không chạy lại để ghi đè phiên bản đã khóa. Hash bảo vệ khỏi drift vô tình, không phải chữ ký chống người có quyền sửa đồng thời manifest và dữ liệu.

Chỉ đưa `*.inputs.json` đã export vào bước generation, không đưa file authoring, nhãn hoặc review packet vào model. Export dùng schema nghiêm ngặt và cắt theo `availableAt <= asOf`. `respond_in_simulation` chỉ là metadata của fixture, không cấp quyền hành động thật. Corpus chưa có adapter chạy generation; kết quả từ provider phải được thu riêng, kiểm điều kiện rồi import.

Run input theo `EvaluationRun` trong [intelligence-review.ts](../../src/evaluation/intelligence-review.ts): `runId`, `candidateId` nhận diện phiên bản/config, `corpusHash`, `split`, `trials`, `conditions` (source snapshot, tool policy, budget, runtime, cache) và `attempts`. Mỗi attempt có family/trial, status, answer, elapsed gồm queue, input/output tokens và cost USD. Ghi giá trị không biết là null; không bỏ failure/cancel/budget exhaustion. Kết quả thiếu attempt được báo incomplete. Conditions chỉ là metadata khai báo, công cụ không chứng minh provider thực sự tuân theo chúng.

Người chấm chỉ nhận `review-packets.json` và `judgments-template.json`; giữ `private-mapping.json` riêng. Packet không kèm candidate ID/token/cost. Nội dung câu trả lời có thể tự tiết lộ model; cần ghi nhận nguy cơ này trước chấm, không sửa câu trả lời để cải thiện điểm. Điền reviewer ID, A/B/tie, lý do ngắn, contextResolved, factualError, scopeViolation; chấm understanding/usefulness từ 0–2, interaction/analysis/diversity từ 0–2 hoặc null nếu không áp dụng. Không cộng điểm thành một chỉ số intelligence. Phải phân xử nhiều reviewer trước import; duplicate/unknown judgment bị từ chối.

Report có hash corpus, hash hai run, hash judgments, reviewer IDs, mẫu số family/trial, win/tie/loss, Wilson 95%, context n/N và telemetry với số mẫu thiếu. P95 gồm mọi attempt được ghi; nếu thiếu attempt thì không so tỷ số p95. `completedAnswers` không phải verified task completion. `qualityGate` chỉ báo signal/no-signal/blocked/incomplete; không tự release hoặc promote memory. Muốn đo transfer vẫn cần thí nghiệm memory off/current/proposed và integration store riêng.

`evaluation-event.json` ghi mỗi lần import kết quả và có dùng reserved split không. `heldoutStatus` trong manifest mô tả **thời điểm freeze**; nếu sau đó dùng kết quả để tuning, cập nhật hồ sơ thí nghiệm và tạo reserved set mới trước đánh giá cuối. Không chỉnh manifest cũ để giả vờ chưa dùng.

## Kết quả và giới hạn hiện tại

- [Audit corpus](corpus/audit.json): 80 development, 40 reserved; 24 reserved contextual, một future source bị loại; zero exact/source ID conflict hoặc near-duplicate theo four-word Jaccard >= 0,5.
- [14 scoped tests](evaluation-tooling-tests.json) đạt. [Sáu kiểm tra CLI](evaluation-cli-verification.json) đạt bằng mock output/judgment, không có kết quả model/human. Typecheck/build được ghi tại [verification](verification.md).
- T030 vẫn mở: cần review độc lập về trùng ý, quan hệ nguồn và family independence. Đặc biệt các starter là mô tả component fixture, chưa được coi là 12 hội thoại độc lập đã nghiệm thu. Không đổi mẫu số 120 thành tuyên bố 120 quan sát độc lập thực tế.
- T018/T031 vẫn mở: chưa có đầu ra model thực, blind human comparison hoặc bằng chứng depth/diversity/transfer. Không dùng kết quả kiểm tra CLI làm điểm intelligence.
