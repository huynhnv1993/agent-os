# Đề xuất trang quản trị dữ liệu, RAG và học hỏi

Ngày 15/12/2026 — DRAFT, chưa triển khai giao diện. Phạm vi theo yêu cầu của owner: xem dữ liệu các nhóm, cấu hình hệ thống, mở rộng chức năng và ý tưởng. Áp dụng cách lập đề xuất Builder của `office-hours`; dùng source hiện tại, không gửi dữ liệu nhóm đi nghiên cứu bên ngoài.

## Mục tiêu và nguyên tắc
Owner phải trả lời được: nhóm nào đang được thu thập, đã lưu gì/còn thiếu gì, dữ liệu nào đã được dùng cho RAG, vì sao một câu trả lời chọn nguồn đó, hệ thống học được gì và ai đã thay đổi cấu hình. Bốn trạng thái **thu thập / phân tích / lập chỉ mục / được phép sử dụng** độc lập; không dùng một nhãn “đã xử lý” cho tất cả.

Giả định thiết kế: bản đầu dành cho owner, tiếng Việt, desktop trước nhưng dùng được trên điện thoại; truy cập local trước, không tự mở Internet/LAN. Archive vẫn cô lập theo account/group; nhóm “AI khắp mọi nơi” tiếp tục bị chặn thu thập. Người có quyền quản trị một nhóm Telegram không mặc nhiên có quyền đọc mọi nhóm của tài khoản owner.

## Dữ liệu hiện có và phần còn thiếu

| Lớp | Source hiện có | Trang quản trị cần hiển thị | Chưa được phép suy ra |
|---|---|---|---|
| Bản gốc tài khoản | `.bot/account-archive/<account>/groups/<chat>/messages`, revisions, tombstones | Nguyên văn, thời gian Telegram/thời gian thu, thread/reply/topic, lịch sử sửa/xoá | Không coi history exhausted là có toàn bộ tin từng tồn tại |
| Media | Media jobs, `.bin`, bytes/hash/retry/reason | Đã tải/đang chờ/bị giới hạn/không khả dụng; tên gốc, MIME, kích thước và nguồn | Chưa quét antivirus, OCR, transcription hay hiểu video |
| Tiến độ archive | status, checkpoints, coverage, run logs | Lần chạy, phạm vi trang đã quét, catch-up, lỗi, queue loss, disk headroom | Coverage hiện là batch, không phải tổng kho; chưa có tổng số tin Telegram để tính % tuyệt đối |
| Hội thoại bot / RAG | `.bot/groups`, `GroupMemoryDb`, `HybridRagIndex` | Q&A, knowledge, decision, document/image-note chunks, embeddings | Nhóm có trong archive chưa chắc có trong RAG |
| Tri thức có phiên bản | Cognitive assets, links, provenance | Loại tri thức, lifecycle, version, nguồn/phụ thuộc, mâu thuẫn và kết quả sử dụng | Điểm fitness không phải chứng nhận nội dung đúng |
| Vận hành | heartbeat, metrics, audit, delivery receipts | MTProto, provider, resource, lỗi, pending/unknown delivery, thay đổi cấu hình | Receipt đã gửi không đồng nghĩa task hoàn tất; không tự replay pending/unknown |

`HybridRagIndex.getRagStats` đã có sáu loại số đếm. Cognitive schema đã có lifecycle và quan hệ `derived_from`, `contradicts`, `supersedes`... Nhưng chưa có web admin/API quản trị chuyên dụng trong phạm vi source đã kiểm tra. `CognitiveRagEngine.assembleCognitiveProgram` có ghi retrieved/outcome và remembered state: không gọi trực tiếp từ nút xem thử rồi coi đó là thao tác chỉ đọc.

## Các màn hình đề xuất

### 1. Tổng quan và danh sách nhóm — P0
Một hàng mỗi account/group: tên nhóm, bot có mặt hay trạng thái chưa biết, quyền thu thập hiệu lực, tin hiện hành/phiên bản/media theo loại, dung lượng, mốc cũ nhất/mới nhất **đã quan sát**, tin cuối thu được, lần chạy cuối, lỗi/chờ xử lý, trạng thái RAG riêng. Lọc theo tài khoản, nhóm đang thu/bị chặn/lỗi, khoảng thời gian, có media chưa tải.

Phân biệt “bot không có mặt” với “Bot API không truy cập được”; không gắn nhãn dựa riêng vào việc thiếu thư mục bot. Nhóm bị chặn vẫn có thể hiện metadata cấu hình và lý do chặn; không chạy collector hoặc đọc lại Telegram để trang trí dashboard.

### 2. Trình duyệt dữ liệu nhóm — P0
Timeline tin nhắn và topic/thread; tìm kiếm trong nhóm theo từ khoá, ngày, loại media và ID nguồn. Mỗi tin có bản hiện hành, so sánh revision, tombstone nếu có, nguyên văn và liên kết tới phân tích/tri thức dẫn xuất. Media dùng gallery ảnh, danh sách tài liệu, audio/video khi preview an toàn đã sẵn sàng. Có nút đi tới tin Telegram khi loại nhóm và quyền hỗ trợ.

Panel chi tiết tách bốn cột trạng thái thu/phân tích/index/use. Tệp thiếu hiện nguyên nhân, lần thử, thời điểm thử lại. Export theo nhóm/khoảng ngày/loại, xem trước phạm vi, có manifest/hash; export là thao tác có audit và kiểm quyền, không trộn nhóm mặc định.

### 3. RAG Inspector — P0
Chọn nhóm và nhập câu hỏi; chạy retrieval-only bằng snapshot/chế độ read-only. Hiện ứng viên, loại nguồn, đoạn trích, lexical/vector/combined score khi thuật toán thực sự cung cấp, nguồn/version, đã chọn/đã loại và lý do (scope, correction, freshness, provenance, budget...). Điểm không được diễn giải thành phần trăm độ đúng.

So sánh lexical / semantic / hybrid trên cùng bộ dữ liệu; xem dữ liệu chưa embed, embedding model, tài liệu stale/mâu thuẫn. Tách lượt kiểm tra hiện tại khỏi trace lịch sử production. Trace lịch sử đầy đủ cần instrumentation mới; dữ liệu thiếu phải ghi “chưa ghi nhận”, không tái dựng như sự thật. Chế độ tạo câu trả lời bằng model là opt-in sau, có provider/budget và không cấp tool actions.

### 4. Kho tri thức và hộp thư duyệt học hỏi — P0 đọc, P1 ghi
Xem data, algorithm, playbook, idea, mental model, wisdom; lifecycle đúng schema (`candidate`, `active`, `verified`, `canonical`, `mutated`, `extinct`). Theo dõi version, nguồn gốc, điều kiện áp dụng, failure boundaries, dependencies và mâu thuẫn. Hiển thị số lần retrieved/applied/helped/regressed cùng nguồn feedback và giới hạn mẫu.

P1: duyệt/từ chối candidate, sửa tri thức sai, so sánh bản sửa, thu hồi và xem tác động dây chuyền. Đưa dữ liệu archive vào RAG theo **collection được chọn và owner duyệt**, có lineage, opt-out, retention và thao tác hoàn tác/invalidate. Không tự promote lên vault chung chỉ vì nội dung có vẻ hữu ích.

### 5. Cấu hình hệ thống và từng nhóm — P0 xem, P1 thay đổi
Hiện giá trị cấu hình thực tế, nguồn kế thừa (mặc định/global/group), override, hiệu lực runtime, giá trị đang chờ áp dụng và yêu cầu restart. Preview diff trước khi lưu, validate, audit ai/đâu/lúc nào và rollback. Cấu hình nhạy cảm chỉ hiển thị trạng thái “đã thiết lập”; không gửi session/token/key xuống trình duyệt.

| Nhóm cấu hình | Nội dung | Tình trạng hiện nay |
|---|---|---|
| Thu thập | allow/disable, lịch khám phá, số nhóm/trang, backfill/catch-up | Global env đã có; lịch/override từng nhóm cần bổ sung |
| Media/lưu trữ | loại tệp, max file, bytes/lượt, disk reserve, quota nhóm, retry | Giới hạn global đã có; quota/loại media từng nhóm chưa có |
| Phân tích | local/LLM, OCR/STT, ngôn ngữ, khoảng dữ liệu, ngân sách | Archive hiện chỉ local statistics; các chế độ khác là đề xuất |
| RAG | nguồn được phép index, chunking, embedding model, top-K, score threshold, context budget, freshness | Có cơ chế trong code; chưa có đầy đủ config API/override runtime |
| Học hỏi | admission, mức duyệt, correction, promotion, transfer scope | Có guard và lifecycle; cần UI và chính sách collection archive |
| Provider | tuyến model, timeout/fallback, trạng thái credential, usage | Không để model/browser chọn endpoint tuỳ ý; đổi provider cần đánh giá dữ liệu đi ra |
| Dữ liệu | retention, backup/restore, export, quyền truy cập | Không bật retention xoá tự động; backup archive phải bổ sung riêng |

Tách quyền **thu thập / đọc quản trị / lập chỉ mục / dùng trả lời / chia sẻ tri thức / xuất dữ liệu**. Nút bật bot trả lời không đồng thời bật collector, và ngược lại. Disabled-group policy có ưu tiên cao hơn mọi preset; không có nút “bật tất cả” ghi đè danh sách chặn.

### 6. Công việc nền và chất lượng dữ liệu — P0 xem, P1 điều khiển
Theo dõi backfill, catch-up, download, phân tích, index và repair riêng. Có trạng thái waiting/running/deferred/failed/completed/cancelled khi job engine hỗ trợ. Retry theo job/nhóm, pause/resume, ngân sách, lịch và lý do dừng. Các nút chưa có backend phải được đánh dấu chưa hỗ trợ.

Chất lượng dữ liệu: tệp thiếu/hash bất thường, revision trùng, orphan chunks, embedding cũ, nguồn đã thu hồi, queue overflow, dữ liệu chưa phân tích, backup cũ. Danh sách sửa chữa mặc định chỉ báo cáo; thao tác sửa có dry-run, phạm vi và verifier.

### 7. Hoạt động bot, kiểm toán và nghiệm thu — P1
Xem câu hỏi/câu trả lời theo quyền, evidence thực sự sử dụng, model/version, thời gian từng phase, tool actions đã được duyệt và receipt. Không hiển thị suy luận nội bộ của model; hiển thị quyết định có cấu trúc và bằng chứng. Đối soát pending/unknown delivery bằng dữ liệu thật trước bất kỳ lần gửi lại.

Bộ đánh giá có test cases, regression, review người dùng, tỷ lệ thiếu nguồn, lỗi scope, latency và chi phí khi provider cung cấp. So sánh cùng corpus/snapshot và cùng budget; không dùng một điểm “AI thông minh” tổng hợp thiếu căn cứ.

## Ý tưởng tạo thêm giá trị — P2
1. **Bản tin tri thức riêng:** hôm nay học được gì, điều gì thay đổi, điều nào mâu thuẫn; mỗi mục dẫn về nguồn. Hiển thị trong dashboard trước, không tự gửi nhóm.
2. **Hộp thư cần xử lý:** gộp media lỗi, candidate chờ duyệt, nguồn bị sửa và câu hỏi chưa trả lời được thành việc có ưu tiên.
3. **Hỏi kho đã chọn:** tìm kiếm/hỏi đáp trên một hoặc nhiều collection được owner chọn, nêu rõ scope; kết quả nhiều nhóm giữ nhãn nguồn, không tự tạo trí nhớ chung.
4. **Đường đi của kiến thức:** click một câu trả lời → chunks → tin/media gốc → bản trích xuất → version tri thức; hiện những bước chưa có evidence.
5. **Bản đồ chủ đề theo thời gian:** chủ đề tăng/giảm, tài liệu mới, câu hỏi lặp lại; tránh suy đoán thuộc tính nhạy cảm của thành viên.
6. **What-if cho RAG:** xem đổi chunking/model/top-K làm thay đổi kết quả thế nào trên snapshot, trước khi reindex production.
7. **Mô phỏng chi phí/dung lượng:** dự báo theo tốc độ quan sát, ghi khoảng bất định; cảnh báo gần quota và thời gian backup dự kiến.
8. **Không gian nghiên cứu cá nhân:** ghi chú/bookmark/collection do owner chọn, có provenance; tách khỏi phát ngôn của người gửi gốc.

## Bố cục đề xuất
```text
Điều hướng: Tổng quan | Nhóm | Tin & Media | RAG | Tri thức | Công việc | Cấu hình | Kiểm toán
Thanh phạm vi: [Tài khoản] [Nhóm/Collection] [Khoảng thời gian] [Dữ liệu cập nhật lúc...]
Danh sách: số liệu có timestamp/denominator, lọc và phân trang
Chi tiết: Nội dung | Nguồn & phiên bản | Phân tích | RAG | Quyền sử dụng | Sự cố
```
Trạng thái nhóm bị chặn phải luôn thấy ở đầu trang; dữ liệu stale, chưa phân tích và lỗi có nhãn riêng. Ưu tiên bảng/timeline cho dữ liệu nhiều dòng; không biến toàn bộ màn hình thành thẻ thống kê.

## Phương án kỹ thuật
| Phương án | Ưu điểm | Đánh đổi |
|---|---|---|
| A — web nhỏ cùng process bot | Ít wiring, bản demo nhanh | Quét file/query web có thể ảnh hưởng nhận tin; web lỗi có thể kéo theo bot |
| B — admin process riêng, adapter đọc có scope | Tách tài nguyên và quyền; mở rộng jobs/config rõ ràng | Thêm service và giao thức lệnh có audit |
| C — báo cáo tĩnh định kỳ | Ít phụ thuộc, dễ xuất/chia sẻ có chọn lọc | Không đáp ứng truy vấn tương tác/cấu hình |

**Đề xuất B**, bắt đầu read-only. Tái dùng Node/TypeScript và hợp đồng dữ liệu hiện có; chọn UI stack trước khi cài dependency. Không mở SQLite writable/khởi chạy migration chỉ để xem stats. Không phục vụ `.bot` bằng static directory; API nhận opaque IDs, xác minh account/group phía server. Không tải HTML/SVG/tệp thực thi dưới origin quản trị; preview cần chuyển đổi/kiểm tra định dạng và resource limits.

Không quét toàn bộ archive trên mỗi HTTP request. Dùng phân trang và cache/snapshot có timestamp; khi dung lượng tăng, tạo derived index có thể rebuild, không sửa raw archive. Read-only query không được ghi retrieved/outcome, khởi chạy ML download, promote, execute tools hoặc gửi tin.

## Thứ tự triển khai và nghiệm thu
1. **P0:** spec/auth/local binding + API đọc có scope; tổng quan, nhóm/tin/media metadata, RAG retrieval-only, tri thức/provenance và cấu hình hiệu lực read-only. Dữ liệu thật nhưng không đổi state nghiệp vụ khi xem.
2. **P1:** cấu hình có version/diff/rollback; job control có idempotency; export/backup; duyệt learning và đưa collection archive vào RAG có kiểm soát.
3. **P2:** OCR/STT/semantic media được duyệt, bản tin tri thức, bản đồ chủ đề, what-if RAG và evaluation dashboard.

Gate: truy cập không có quyền không đọc được nhóm khác; không lộ token/session; query xem thử không đổi counters/DB; upload/message HTML không chạy script; preview không dùng arbitrary path; nút retry không vượt denylist; group bị chặn không bị mở lại. Giao diện phải kiểm tra trong browser với empty/loading/error/stale states và phân trang dữ liệu lớn. Chỉ tiêu tốc độ đo trên tập dữ liệu thật và quy mô đã ghi rõ, không tự cam kết trước benchmark.

Quyết định còn cần chốt trước triển khai: chỉ owner hay thêm viewer/operator; truy cập local hay từ xa; UI stack/dependencies; ngân sách semantic analysis; chính sách retention và collection nào được phép đưa vào RAG. Các lựa chọn này không cản trở việc hoàn thiện đề xuất và bản read-only theo giả định local/owner đã nêu.
