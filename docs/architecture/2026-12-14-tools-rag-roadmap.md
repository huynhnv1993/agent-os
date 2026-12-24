# Đề xuất nâng cấp tool và RAG

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](../../specs/012-intelligence-and-learning/code-wave14.md).

**Theo dõi đợt 13 — 15/12:** [Context freshness, source accounting và DNS pinning](../../specs/012-intelligence-and-learning/code-wave13.md); **22/33 task hoàn tất cục bộ, 11 task mở.** [Các quyết định tiếp theo](../../specs/012-intelligence-and-learning/pending-decisions.md). Các mốc phía dưới là lịch sử.

**Theo dõi đợt 12 — 15/12:** [Kế hoạch còn lại](../../specs/012-intelligence-and-learning/remaining-plan.md), [quyền ghi và kho tri thức](../../specs/012-intelligence-and-learning/code-wave12.md): **21/33 task**, 214/214 scoped tests, typecheck/build đạt. Mười hai task và model/human gates còn mở; các mốc dưới đây là lịch sử.

**Theo dõi đợt 11 — 15/12:** [Code fixes và các gate còn mở](../../specs/012-intelligence-and-learning/code-wave11.md); 105/105 scoped tests, 19/33 task hoàn tất. Mục tiêu intelligence/model/human vẫn cần đánh giá riêng.

**Hợp nhất ngày 15/12/2026:** ưu tiên sản phẩm cao nhất là hiểu người, phân tích, tương tác và học từ kho tri thức. [Báo cáo hiện hành](2026-12-15-system-review.md), [kế hoạch 9 gói](../../specs/012-intelligence-and-learning/plan.md) và [33 task](../../specs/012-intelligence-and-learning/tasks.md) tiếp nhận toàn bộ đề xuất này. RAG/evidence vào WP-02, context vào WP-03, learning vào WP-04, capability/message/artifact/multi-source vào WP-05; đo lường/model vào WP-09. Roster/send_messages của Spec 008 đã triển khai; không đưa lại chúng vào backlog như tính năng chưa có.

Các nhãn P0/P1/P2 và thứ tự bên dưới là xếp hạng tại thời điểm báo cáo gốc. [Evaluation contract mới](../../specs/012-intelligence-and-learning/evaluation.md) dùng 120 family (80 dev/40 held-out), thay đề xuất 60 và gate completion 95% lịch sử; dataset/gate mới chưa được thực hiện. Bằng chứng runtime ngày 14/12 không xác nhận trạng thái ngày 15/12.

Ngày đánh giá: 2026-12-14, UTC+7. Đọc trực tiếp code hiện tại; không coi tài liệu kiến trúc cũ là trạng thái đã triển khai. Đây là đề xuất cho phần mở rộng; riêng lỗi gửi tin riêng đã được triển khai trong spec 008: 63 tests, 3 thử nghiệm lập kế hoạch với model, typecheck/build và kiểm tra runtime đạt. Xem specs/008-separate-text-delivery/verification.md. Các phần RAG dưới đây chưa triển khai.

## Quyết định đề xuất

**Tiến độ sau báo cáo:** Spec 012 WP-01/WP-02 đã triển khai cục bộ eligibility, provenance và whole-unit packing; xem [verification mới](../../specs/012-intelligence-and-learning/verification.md). Các tuyên bố “chưa triển khai” trong bối cảnh gốc ở trên không áp dụng cho phần này nữa. Source expansion, capability, human interaction và reliable learning còn mở; chưa deploy đợt mới.

Giữ kiến trúc hiện có và sửa ba hợp đồng: bot biết khả năng nào đang dùng được; bot truy xuất được đúng bằng chứng; bot biết kết quả hành động đã hoàn tất hay chưa. Chưa có bằng chứng cần thay database, thêm framework agent hay fine-tune. Không dùng tên người, tên nhóm hoặc mẫu câu cụ thể làm điều kiện chọn hành động.

Vấn đề có hai phần: thiếu khả năng có thể kiểm chứng bằng code; chất lượng chọn tool/nguồn phải đo bằng nhiều hội thoại thử. Ưu tiên bằng chứng thực thi, sau đó độ đơn giản và khả năng hoàn tác.

## Hiện trạng có bằng chứng

| Điều đã xác minh | Hệ quả | Nguồn |
|---|---|---|
| Trước spec 008, schema không có gửi văn bản riêng theo danh sách; Telegram publisher chỉ có link/ảnh/video/file | Không thể giải quyết bằng cách nhắc model mạnh hơn | `src/ai/action-schema.ts`, `src/telegram/publisher.ts`; regression mới thất bại trước sửa |
| Catalog và discover_tools đã có; tool schema được mở trong ReAct | Mở rộng registry hiện tại, không dựng router thứ hai | `src/ai/tool-discovery.ts`, `src/telegram/ai-query-pipeline.ts` |
| ContextBudget bỏ auto-RAG ở lite; query rewriter có gate regex, chỉ dùng 5 lượt và cắt mỗi lượt 180 ký tự | Có thể mất tiền đề ở các câu tiếp nối; cần replay để định lượng, không khẳng định mọi câu ngắn đều sai | `src/ai/context-budgeter.ts`, `src/ai/query-rewriter.ts` |
| Auto-RAG hiện lấy 4 hit; hybrid có FTS5, vector 384 chiều, RRF, ưu tiên nguồn, độ mới và trust tier | Nền tảng retrieval đã tồn tại; cần nâng chọn nguồn và bằng chứng thay vì thêm một vector DB | `src/telegram/ai-query-pipeline.ts`, `src/storage/hybrid-rag-index.ts` |
| KB đang active, confidence và valid_until được lọc; có cơ chế supersede khi đính chính | Không xây lại correction/versioning; bổ sung kiểm chứng và nguồn gốc | `src/storage/hybrid-rag-index.ts` |
| Đầu ra RAG cho prompt hiện là nhãn, ngày, đoạn trích; RRF score là điểm xếp hạng | Không coi score là xác suất đúng; cần đọc đầy đủ nguồn khi đưa ra kết luận quan trọng | `formatHybridRagForPrompt`, `searchHybrid` |
| History search ghép hybrid, SQLite search và scan transcript, đổi thang điểm bằng hệ số | Cần đo trùng lặp và thứ tự xếp hạng giữa nguồn; chưa có benchmark chứng minh các hệ số tối ưu | `src/storage/history-search.ts` |
| Image focus đã giữ output theo chat/topic/requester, nhưng ở RAM | Restart mất tham chiếu ngầm; không thể dùng RAG văn bản thay cho ảnh đầu ra | `src/ai/image-focus.ts`, spec 007 |
| Bridge health thành công nhưng chỉnh ảnh trả 503; proxy OpenAI edits trả 404 | Cần phân biệt tool tồn tại, cấu hình đủ, endpoint hỗ trợ và tác vụ chạy thành công | Báo cáo probe trong spec 007 |

## Các tool nên bổ sung hoặc nâng cấp

| Ưu tiên | Tool/hợp đồng | Tác dụng và đầu ra | Cách triển khai nhỏ nhất |
|---|---|---|---|
| P0 | `get_group_members` | Danh sách thành viên đã biết, ID để tag, phân trang, giới hạn độ bao phủ | Tái dùng MemberRosterStore; không tuyên bố lấy đầy đủ mọi thành viên Telegram. Kiểm tra membership khi gửi |
| P0 | `send_messages` | Nhiều tin riêng, mentions có cấu trúc, biên nhận từng tin, kết quả partial | Tái dùng publisher và intent authorization. Chỉ nhóm hiện tại, giới hạn số tin, gửi tuần tự, chống trùng. Đã triển khai trong spec 008 |
| P0 | `inspect_capabilities` | Khả năng theo thao tác: available/unsupported/unconfigured/degraded/unknown, lý do và thời điểm kiểm tra | Registry sinh từ schema + adapter config + kết quả probe gần nhất; không tự chạy probe trả phí trên mỗi câu chat |
| P0 | `get_message_context` | Lấy tin cụ thể, reply chain, đoạn lân cận và các artifact liên quan | Dùng message IDs trong SQLite/MTProto; giới hạn chat/topic, số tin và byte. Giữ quan hệ hội thoại thay vì chỉ tìm câu gần nghĩa |
| P0 | Mở rộng `load_media` thành đọc artifact khi cần | Tải đúng nguồn ảnh/tài liệu; trả loại nội dung, nguồn, trạng thái local và dữ liệu model đọc được | Giữ opaque artifact ID và sandbox resolver. Chỉ mở rộng loại media có adapter đọc thực tế; không thêm tool trùng chức năng |
| P1 | `get_task_status` | Phân biệt đang tìm nguồn, chờ duyệt, đang xử lý, đã gửi, thất bại; kèm ID kết quả | Trước hết dùng trạng thái thực thi/consent hiện có. Chỉ lưu bền khi bộ test restart chứng minh nhu cầu; mọi thay đổi persistence phải thiết kế riêng |
| P1 | Nâng `sync_telegram_history` và `download_media` | Phân biệt tải mới, tiếp tục cursor, sửa file thiếu; trả độ bao phủ và lỗi | Bổ sung mode rõ ràng vào tool hiện có. Không tạo thêm một tool bulk-download cạnh tranh |
| P1 | Nâng `search_history` | Filter thời gian/người gửi/chủ đề, trả source IDs và cho phép mở rộng hội thoại | Dùng query contract có cấu trúc; không suy ra chủ thể từ người gửi |
| P2 | Nâng `correct_knowledge` và feedback | Đề xuất sửa fact kèm bằng chứng, quan hệ supersedes và kết quả kiểm chứng | Tái dùng correction hiện có, bảo toàn quyền sửa và audit. Không biến mọi lời phê bình thành rule/memory mới |

Không thêm tool riêng như greet_everyone, beard_for_person hoặc find_specific_member. Những hành vi đó là tổ hợp ngữ nghĩa của các công cụ chung. Bot quyết định dùng công cụ; code xác thực danh tính, nguồn và quyền.

## RAG nên sửa cụ thể thế nào

### 1. Tách nguồn thông tin theo nhiệm vụ

Working context giữ yêu cầu hiện tại, reply chain, ảnh được chọn và việc còn dang dở. Roster giải quyết người nhận. Trạng thái adapter trả lời khả năng thực tế. KB/decision/history giải quyết kiến thức và chuyện đã nói. Không dùng câu trả lời cũ của bot để kết luận hiện tại bot có/không có một tính năng.

Ví dụ: muốn chào từng người cần roster và send_messages, không cần truy vấn toàn bộ KB. Muốn vẽ tiếp trên ảnh vừa gửi cần artifact đang chọn; chỉ tìm lịch sử nếu nguồn chưa xác định.

### 2. Giữ retrieval khả dụng dù không chạy auto-RAG

Cho model chọn truy xuất dựa trên yêu cầu và ngữ cảnh đã xác định, qua tool có schema. Heuristic độ dài chỉ nên quyết định ngân sách tìm kiếm tự động, không tước quyền truy xuất hoặc trở thành chân lý về ý định. Không thêm regex để chữa từng câu “làm tiếp”, “cho anh”, “từng người”.

Chưa cần thêm một LLM planner bắt buộc. Dùng lượt model hiện có; chỉ thử resolver riêng nếu replay cho thấy không đạt chất lượng với cùng dữ liệu/tool.

### 3. Truy vấn có cấu trúc và giữ bản gốc

Đề xuất query gồm originalText, semanticQuery, entityRoles, timeRange, sourceTypes, reply/message/artifactRefs. EntityRoles phân biệt requester, recipient, depictedSubject và sender. Bản rewrite là giả thuyết truy vấn, không được tự sửa ý định của người dùng. Có nhiều tiền đề hợp lý thì trả lựa chọn/clarification, không chọn theo tên gần nhất.

### 4. Candidate retrieval → mở rộng nguồn → chọn bằng chứng

Giữ BM25 + vector làm baseline. Thử lấy tập ứng viên lớn hơn có kiểm soát, hợp nhất theo source ID, mở reply chain/đoạn liền kề cho vài ứng viên đầu, rồi chọn gói bằng chứng ngắn. Không đơn thuần nhét thêm top-k vào prompt. Bỏ bản trùng Q&A/summary khi cùng bắt nguồn một sự kiện.

Reranker là thí nghiệm P1, không mặc định cài model mới. So sánh baseline, mở rộng nguồn không reranker, rồi mới reranker trên cùng snapshot. Nếu chất lượng không tăng đủ so với latency/chi phí thì không áp dụng.

### 5. Evidence contract và khả năng từ chối kết luận

Mỗi evidence cần nguồn có thể mở lại, thời điểm sự kiện và thời điểm thu thập, loại nguồn, người phát biểu, quan hệ đính chính, và trạng thái kiểm chứng. Dùng metadata đã có trước; trường thiếu không được model tự điền. Thay đổi DB chỉ làm sau khi schema hiện tại không đáp ứng và được chấp thuận.

RRF/trust là tín hiệu xếp hạng, không phải chứng nhận sự thật. Phân biệt lời nói, lời hứa và biên nhận hành động. “Đã đồng bộ tin nhắn” không chứng minh file đã tải; “đã tìm thấy” không chứng minh đã gửi; bot từng nói “chỉ một tin” không biến điều đó thành giới hạn hệ thống.

### 6. Media và học từ phản hồi

Kết nối ảnh gốc, crop, ảnh chỉnh và Telegram receipt bằng lineage thay vì tìm lại bằng caption. Xử lý restart bằng metadata artifact có kiểm soát nếu cần; không lưu ảnh/embedding vào MEMORY.md.

Giữ log thất bại để điều tra nhưng không dùng câu trả lời lỗi làm fact đáng tin. Chỉ tăng điểm quy trình khi có outcome tương ứng hoặc phản hồi người dùng đủ rõ. Code đã có verifiedTools và explicit-positive checks ở pipeline; cần đo thêm cách attribution của cognitive-rag vẫn dựa vào token overlap. Đây là giới hạn đo lường, chưa phải bằng chứng mọi lesson hiện tại bị nhiễm.

## Đo trước khi đổi model hoặc fine-tune

### Dấu vết để trả lời “bot đã truy vấn RAG chưa?”

Không thể kết luận từ câu trả lời Telegram. Mỗi lượt nên có một trace ID liên kết quyết định retrieval, nguồn tìm kiếm, số ứng viên, source IDs được chọn, tool được đề xuất/cho phép/thực thi, thời gian và receipt hoặc lỗi. Ghi rõ skip reason khi auto-RAG không chạy, đồng thời phân biệt truy vấn thủ công qua search_history. Tái dùng metrics/audit hiện có; không log API key, nội dung ảnh hoặc toàn bộ hội thoại mặc định. Trace phải phân biệt lỗi không tìm thấy nguồn, chọn sai nguồn, chọn sai tool, thiếu quyền và provider thất bại. Một chỉ số success chung không giải thích được các loại lỗi này.

Các hợp đồng nhỏ nên thống nhất qua schema hiện tại: capability trả trạng thái cùng checkedAt và evidence; message context trả source IDs cùng reply/artifact refs; execution trả status cùng receipts và pending/failed items. Các trường không có bằng chứng được đánh dấu unknown. Model chọn hành động theo ý nghĩa; code áp giới hạn phạm vi, xác thực và ngân sách. Không đưa toàn bộ schema vào mọi lượt: dùng catalog ngắn và discovery đang có.

Không có dataset huấn luyện sạch hoặc bằng chứng lỗi kiến thức nền đủ để biện minh LoRA. Giai đoạn này cần thêm 0 GB VRAM huấn luyện; giữ embedder CPU đang có. RAM/latency của reranker hoặc embedding thay thế phải benchmark thực tế, không suy ra từ tên model.

Đề xuất bộ replay ban đầu 60 hội thoại độc lập: phát ngôn tiếp nối, tag/tách tin, người gửi khác người trong ảnh, đổi ảnh rõ ràng, nhóm/topic xen kẽ, reply ảnh trước restart, lịch sử quá cũ, đính chính mâu thuẫn, provider lỗi và dữ liệu thiếu. Chia theo toàn bộ hội thoại/task family: 40 để phát triển, 20 giữ riêng. Không để tên người, đáp án, summary sinh sau hoặc biến thể cùng hội thoại rò vào tập giữ riêng. Quy mô này là điểm khởi đầu, không đủ để tuyên bố độ tin cậy production.

Đo riêng: evidence recall@k và precision; chọn đúng người/ảnh; task completion có receipt; tỷ lệ hỏi lại thừa; tuyên bố thành công không có bằng chứng; hành động ngoài quyền; p50/p95 latency; số lượt model/tool; token/chi phí mỗi tác vụ hoàn tất. Ghi cả trường hợp vector không sẵn sàng và partial failure, không loại chúng khỏi thống kê.

Gate đề xuất: không có sai nhóm/sai người/gửi trùng/tự ghi memory trong fixture an toàn; ít nhất 95% hoàn tất trên tập tác vụ rõ nghĩa và khả thi đã định nghĩa; kết quả chất lượng phải kèm số mẫu và khoảng bất định. Đây là mục tiêu đề xuất, chưa phải kết quả đạt được. Với 20 ca giữ riêng, một ca sai đã tương đương 5%; phải mở rộng và chạy nhiều lần trước khi quyết định thay model.

Thử từng thay đổi: baseline → context/source expansion → evidence packing → reranker → embedding/model khác. Giữ cùng data/tools/budget và ghi cấu hình. Chỉ xem xét fine-tune sau khi các hợp đồng dữ liệu và công cụ đã ổn mà lỗi ngữ nghĩa vẫn lặp trên tập giữ riêng đủ lớn.

## Thứ tự triển khai và câu hỏi kiểm chứng

### Bổ sung từ sự cố thực tế: nghiên cứu nhiều nguồn

Hiện web_search dùng một nhà cung cấp DuckDuckGo HTML, dù kết quả có thể trỏ tới nhiều website. Spec 009 đã triển khai cache, hàng đợi và cooldown trên challenge/429; đó là kiểm soát lỗi, chưa phải nghiên cứu đa nguồn. Không coi thông báo challenge là bằng chứng cạn quota OpenAI.

Đề xuất mở rộng chính web_search/fetch_url và collector hiện có trước khi thêm một tool research mới:

1. Registry nhà cung cấp lấy từ cấu hình và readiness thực tế. Có adapter, đủ cấu hình và hỗ trợ endpoint mới được tham gia; không giả định API key chat có quyền tìm kiếm. Khi một provider unavailable, chọn provider khả dụng khác trong ngân sách; không vượt CAPTCHA hoặc tự tải công cụ mới.
2. Lập kế hoạch bằng các mệnh đề cần xác minh, thời điểm dữ liệu và tiêu chí hoàn tất. Tìm song song có giới hạn, cache/coalesce truy vấn giống nhau và tôn trọng Retry-After. Giới hạn tổng request, thời gian và chi phí ở cấp tác vụ, không chỉ giới hạn số vòng model.
3. Ưu tiên dữ liệu gốc có cấu trúc, sau đó nguồn đối chiếu độc lập. Canonicalize URL, loại bản sao và lưu nguồn gốc; nhiều website chép cùng một nguồn không được tính là nhiều bằng chứng độc lập.
4. Chuẩn hóa kỳ, múi giờ, cửa sổ thống kê và định nghĩa chỉ số trước khi so sánh. Các phép đếm, khoảng cách, lân cận và biến đổi trên tập dữ liệu chuẩn phải tính tại máy chủ. Không tìm web riêng cho từng ô của bảng nếu đã có dữ liệu gốc đủ dùng.
5. Kết quả trả về gồm mệnh đề, giá trị, kỳ/cửa sổ, nguồn, thời điểm thu thập và trạng thái verified/disputed/missing. Nếu chưa đủ nguồn hoặc nguồn mâu thuẫn, nêu chính xác phần thiếu; không lấy đa số website làm chân lý và không gọi báo cáo là đầy đủ.

Kiểm chứng bằng fixture: provider đầu trả 429, provider khác có dữ liệu; hai URL sao chép cùng nội dung; hai nguồn khác mốc ngày; dữ liệu gốc đủ tính nhưng không cần gọi tìm kiếm thêm; mọi nguồn thất bại; hạn mức toàn tác vụ cạn. Chưa thêm provider/key/package mới trong bản sửa spec 009.

1. Hoàn tất send_messages/get_group_members, outcome và test riêng — giải quyết lỗi hiện tại.
2. Capability status và get_message_context — giảm tự nhận sai khả năng và mất tiền đề.
3. Structured retrieval/evidence packing và bộ replay — đo nền trước khi tối ưu.
4. Thử reranker, rồi embedding khác nếu có lợi đo được. Persistence/task recovery là thay đổi riêng, không gộp lén vào refactor.

Câu hỏi kiểm chứng thiết kế: Nếu người không có username thì tag bằng gì? Nếu gửi tin thứ hai timeout thì có được gửi lại không? Nếu snippet nói “đã làm” nhưng không có receipt thì trạng thái gì? Nếu có hai ảnh từ hai topic thì lấy ảnh nào? Nếu bridge healthy nhưng edits trả 503 thì capability có được gọi ready không?

Bài thử đầu tiên: dùng ba thành viên giả, một người không có username, yêu cầu ba tin riêng; làm lần gửi thứ hai timeout. Kiểm tra tag đúng ID, không gửi tin thứ ba, không gửi lại tin đã thử và kết quả báo partial. Không thử bằng cách tự gửi lời chào vào nhóm thật.
