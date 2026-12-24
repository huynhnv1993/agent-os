# T021 — Đính chính và thu hồi: phần đã triển khai cục bộ

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](code-wave14.md).

**Cập nhật đợt 13:** kiểm snapshot cognitive ID/version/lifecycle trước và sau generation, sau authorization và trước delivery. Khi stale, bỏ draft/action chưa chạy, báo chưa hoàn tất và không cấp learning/utilization credit. [Bằng chứng và giới hạn](code-wave13.md). T021 vẫn mở vì semantic correction, dữ liệu factual ngoài cognitive context, propagation đến bản sao vault và thao tác đã bắt đầu không được giải quyết toàn bộ bởi guard này.

**Cập nhật đợt 10:** tổng backlog hiện là **18/33 hoàn tất**, T021 vẫn mở. Bài học retired bị chặn ở direct adaptation; version được kiểm lại sau async selection, trước use và trước feedback, kể cả vault lookup. 119/119 scoped tests và ablation component đạt; xem [learning transfer](learning-transfer.md) và [verification](verification.md). Phần "16/33" bên dưới là mốc lịch sử đợt 5. Context đã đưa vào generation, semantic paraphrase và propagation giữa bản sao vẫn chưa được nghiệm thu.

Ngày 15/12/2026. T021 **vẫn mở**, không thay đổi tổng 16/33 task hoàn tất. Đợt này sửa tính nhất quán của correction và chặn một số đường khôi phục dữ liệu cũ; chưa nghiệm thu correction ngữ nghĩa tổng quát, global promotion hay transfer. Xem [tasks](tasks.md), [verification](verification.md), [kết quả scoped tests](correction-tests.json).

## Đính chính knowledge_items

Hybrid search chỉ tìm ứng viên, không xác nhận hai phát biểu mâu thuẫn. Chỉ retire bản active, chưa hết hiệu lực, có topic và toàn bộ câu trả lời khớp phát biểu cần sửa. Chuẩn hóa NFC, chữ hoa/thường, khoảng trắng và dấu kết câu; giữ số, dấu tiếng Việt, phủ định và điều kiện. Câu diễn đạt khác hoặc một phần của câu không đủ để thay thế. Khi không xác định được tiền nhiệm, bản mới có thể được admission như lời bổ sung theo cơ chế hiện hữu; không tuyên bố đã thay thế.

Queue ghi hiện có bao trùm tra cứu và transaction SQLite. Admission, insert bản mới, supersedes_id, valid_until và thay đổi FTS/vector cùng savepoint. Bản mới bị từ chối thì giữ bản cũ; lỗi SQLite rollback cả nội dung và chỉ mục. Hàm insert đồng bộ được dùng bên trong transaction, không gọi lại public method có enqueue gây deadlock. Mỗi tiền nhiệm được thay thế có quan hệ supersedes_id riêng; không dùng một liên kết để đại diện cho nhiều bản cũ. Không migration hoặc sửa shape persistence.

Nội dung vượt cap bị từ chối, không cắt mất phủ định cuối câu. Tác giả có source_user_id; câu trả lời lưu nội dung factual để lần đính chính tiếp theo so được chính xác. Không thêm tên người sửa vào cuối claim mới. Dữ liệu legacy có hậu tố tác giả chưa được backfill. Handler báo denied khi không lưu; success chỉ sau khi có savedItem và ghi mã tri thức/counters vào observation.

## Tránh nạp lại phát biểu cũ

`knowledge-corrections.ts` dựng projection mới từ status/supersedes_id trong SQLite. Q&A, doc/image excerpts, MEMORY.md, LONG_TERM_MEMORY.md, transcript, archive search và restart transcript dùng projection ở đường đọc. Dòng có phát biểu đã thay thế được thay bằng ghi chú cùng knowledge ID trước khi excerpt; dữ liệu gốc không bị xóa hoặc viết lại. KnowledgeStore được nối vào projection tại bot factory. Observer lọc batch trước khi tóm tắt và lọc kết quả đọc cho bước compact.

Chỉ correction có trust tier admin mới ảnh hưởng lịch sử nhóm không rõ tác giả. Member sửa mục của mình không được dùng để ẩn nguồn của người khác; admission của chính người đó vẫn chặn phục hồi claim cũ. Quyền member/admin ở write path giữ nguyên. Bản correction tường minh sau này có thể phục hồi giá trị cũ; một lời bổ sung của member không được coi là quyết định phục hồi correction của admin.

Projection đọc tối đa 2.001 bản liên quan để nhận biết overflow ở ngưỡng 2.000; overflow báo evidence không khả dụng và chặn admission nền, không bỏ qua phần correction chưa đọc. Không cache projection qua lượt hoặc restart. Matching literal có ranh giới token để không nhầm cổng 8080 với 80800. Cả dòng có thể bị bỏ, làm mất một phần thông tin hữu ích không liên quan; đây là đánh đổi precision, cần đo loss of useful learning ở T022. Không chứng minh phát hiện được paraphrase, khẳng định ngầm, quote phức tạp hoặc mọi xung đột về thời gian/chủ đề.

## Cognitive assets và phần còn lại

AutoCompiler/SleepMiner không tái tạo nguyên core mechanism của asset extinct/mutated trong cùng domain/scope; trên 2.000 tombstone cần review. Stale enrichment không cập nhật asset đã retire. Passive mining không enrich hoặc tự supersede asset ngoài candidate, và kiểm tra nguồn đã bị đính chính trước/sau bước bất đồng bộ. Cognitive supersede yêu cầu cả hai asset tồn tại cùng store, successor chưa retire, predecessor chưa retire/canonical; cập nhật lifecycle và graph link được rollback cùng nhau nếu ghi lỗi.

**Chưa hoàn thành:** semantic paraphrase/retraction xuyên mọi source version, invalidation của context đã đóng gói hoặc generation đang chạy, propagation từ group sang bản sao vault, owner-private-DM direct vault admission, explicit global promotion với provenance/transfer gate được duyệt và benchmark false admission/loss of useful learning. Bộ lọc KnowledgeStore tùy chọn phải được nối khi tạo custom runtime; bot factory chính đã nối, không khẳng định mọi consumer ngoài repo tự có guard. Các task quyền/policy vẫn theo gate ở plan; không tự sửa auth hoặc global policy để tick T021.

## Kiểm chứng

Scoped suite: 80/80 test, 11 file; trong đó 18 test correction/retraction và integration qua executor, SQLite thật, file tạm synthetic, restart và fault injection. Các file còn lại phủ RAG v4/v9, knowledge store, observer, learning admission, cognitive v13/v15, hybrid RAG, disabled groups và group router. Không cộng với các mốc trước vì giao nhau. Typecheck phát hiện lỗi thứ tự khởi tạo store; đã sửa và kiểm lại đạt. Build, scope/hash và kết quả cuối nằm trong verification. Đây không phải full suite, model-quality hoặc production evidence.
