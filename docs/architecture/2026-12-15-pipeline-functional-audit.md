# Rà soát chức năng và khả năng quan sát — 15/12/2026

## Kết luận

Hệ thống có bộ thu thập, phân tích hồ sơ, trích xuất KB/quyết định, chỉ mục và quan hệ tri thức thật. Tuy nhiên, **chưa có một pipeline tự động hoàn chỉnh từ mọi dữ liệu archive đến phân tích ngữ nghĩa, RAG và trả lời**. Giao diện cũ còn có tác vụ chỉ trả biên nhận, gây hiểu nhầm đã thực thi. Bot production hiện chưa nhận bản sửa worker và MTProto đang bị chặn bởi writer lock cũ.

Nhóm **AI khắp mọi nơi đã được bật**. Kiểm tra `.env`, `.env.docker`, biến môi trường container và giao diện xác nhận không có exclusion. Không khôi phục chính sách tắt cũ.

## Dữ liệu quan sát thực tế

Lần đọc lúc **20:19 ngày 15/12/2026, UTC+7**, không gọi provider hoặc gửi Telegram:

| Bằng chứng | Kết quả | Giới hạn |
|---|---:|---|
| Nhóm hiển thị trong kho | 34 | Các nhóm có dữ liệu, không chứng minh đã lấy toàn bộ lịch sử |
| Bản ghi tin nhắn thống kê | 6.472 | Theo các kho hiện có |
| Media đã lưu | 240 | Không đồng nghĩa đã được hiểu nội dung |
| Media pending/deferred | 526 | Collector hiện chưa tiếp tục được |
| Tài sản tri thức / quan hệ | 72 / 55 | Trong kho nhóm, không bao gồm global vault |
| Hồ sơ thành viên đã lưu | 13, tại 4 nhóm | Hồ sơ theo nhóm, không phải 13 người duy nhất |
| Nhóm có embedding / cognitive assets | 2 / 2 | Phần lớn nhóm archive chưa có RAG |

Nguồn tổng hợp: [live-audit.json](../../specs/016-pipeline-observability/live-audit.json). Không đưa nội dung chat, hồ sơ cá nhân hoặc credential vào báo cáo.

## Chức năng nào thực sự hoạt động?

| Chức năng | Code và bằng chứng | Kết luận hiện tại |
|---|---|---|
| Thu thập MTProto | Có archive, checkpoint, job media; lỗi EEXIST ở writer.lock khi khởi động | Có triển khai, đang bị chặn ở runtime |
| Pull thủ công | Handler mới gọi collector cùng writer, chạy nhiều lượt theo quota; có test lưu message/media | Đã sửa và test; chưa kích hoạt trên bot production |
| Phân tích archive | `analyzeArchivedMessage`: đếm từ/ký tự, tần suất từ, link, loại media | Chỉ thống kê cục bộ; `semanticAnalysis=false`, `mediaContentAnalyzed=false` |
| Hồ sơ từng người | `MemberProfiler.analyzeMember/analyzeGroup`: gọi AI, validate, lưu profile và watermark | Có triển khai thật và dữ liệu đã lưu; không đồng nghĩa mọi member đã có profile |
| Trích xuất KB/quyết định | Profiler lọc nội dung, lưu knowledge_items/group_decisions và lập embedding | Có thực thi trong pipeline hội thoại bot; chưa áp dụng trực tiếp cho toàn bộ archive |
| Nút trích xuất domain trên admin | Executor chưa có; bản sửa trả 501, nút bị vô hiệu hóa | Chưa hoạt động; không báo thành công giả |
| Lập chỉ mục RAG | `backfillGroupEmbeddings` kiểm tra model và tạo tối đa 150 embedding/lượt | Code có; handler sửa đã giới hạn đúng nhóm; model live chưa được probe trong đợt này |
| Test RAG trên admin | Thực thi lexical search thật và đóng gói context | Đã chạy trên dữ liệu thật, không chạy vector cho query hoặc model trả lời |
| Mạng lưới tri thức | Đọc cognitive_assets/cognitive_links, đồ thị tối đa 24 nút; danh sách 100 assets/300 links | Có dữ liệu quan hệ thật; không tự sinh cạnh từ embedding |
| Trừu tượng hóa | Có asset_type/domain/lifecycle; giao diện mới tổng hợp các lớp này | Phản ánh nhãn và tài sản đã lưu; chưa phải tự động hiểu mọi dữ liệu nhóm |
| Avatar | Endpoint mới kiểm tra scope/opt-out rồi đọc profile photo qua Bot API, cache trong RAM | Phụ thuộc quyền Telegram; không vượt giới hạn ảnh riêng tư |
| Kiểm thử hệ thống | Trang mới đọc heartbeat/checkpoint/worker/tables/trạng thái hợp nhất | Kiểm tra điều kiện và dữ liệu hiện hữu; chưa phải một lượt gửi/nhận AI end-to-end |

## Bức tranh dữ liệu

```mermaid
flowchart TD
  T[Nhóm Telegram của tài khoản] --> M[MTProto]
  M --> A[Archive cô lập theo tài khoản và nhóm]
  A --> S[Thống kê từ khóa, link, checkpoint]
  A --> F[Tệp media và metadata]
  A -. Chưa có cầu nhập được duyệt .-> G[Cổng chọn nguồn và quyền sử dụng]
  G -. Chưa triển khai .-> K[Kho RAG theo nhóm]
  B[Hội thoại bot đã lưu] --> P[MemberProfiler]
  P --> H[Hồ sơ thành viên]
  P --> D[Kiến thức và quyết định]
  D --> K
  B --> C[Compiler và hợp nhất định kỳ]
  C --> N[Tài sản tri thức và quan hệ]
  K --> R[Lexical hoặc hybrid retrieval]
  N --> R
  R --> E[Gói bằng chứng]
  E --> L[Model trả lời và tool có kiểm soát]
  L --> V[Đánh giá kết quả, cập nhật vòng đời]
```

Đường đứt là phần chưa nối. Sơ đồ kiến trúc không chứng minh một bản ghi cụ thể đã đi qua mọi bước. Cần dùng trace của từng lượt, ID nguồn và kết quả lưu để xác nhận.

## Dấu vết RAG đã kiểm chứng

Truy vấn `định vị` trên nhóm mẫu: chuẩn hóa thành 2 token → 5 KB + 5 Q&A + 0 quyết định + 3 đoạn tài liệu → 13 ứng viên → 10 nguồn xếp hạng → gói bằng chứng 3.662 ký tự. Vector query, sinh câu trả lời, gửi Telegram và ghi học được ghi rõ **không chạy**. Thời gian từng bước được đo ở đường thực thi.

Truy vấn chỉ có một token như `beacon` không chạy lexical search theo điều kiện của engine hiện tại. UI mới hiển thị lý do này thay vì khiến người dùng tưởng kho RAG trống. Lỗi đọc FTS cũng được ghi thành lỗi nguồn, không bị biến thành một tìm kiếm thành công nhưng rỗng.

## Tự động hóa và giới hạn

- Profiler có trigger sau hội thoại: mặc định 4 tương tác Q&A mới hoặc 15 tín hiệu passive; bỏ qua bot/opt-out. Đây là điều kiện trong code, không phải chứng nhận các trigger vừa chạy.
- Startup catch-up phân tích nhóm pending, tạo embedding, nâng cấp tài sản và vector domain. Ngưỡng và hạn mức khiến một lần khởi động không xử lý hết backlog.
- MemoryConsolidator kiểm tra mỗi 10 phút, hợp nhất vào Chủ nhật từ 23:30 UTC+7, một lần/tuần. Nếu bot tắt qua cửa sổ đó, hiện chưa có cơ chế chạy bù tuần đã lỡ. Cần bổ sung trước khi coi đây là lịch tự động đáng tin cậy.
- Trạng thái hợp nhất lưu chung hệ thống chưa đủ để chứng nhận từng nhóm/từng giai đoạn thành công. Cần run record riêng cho profile, extraction, indexing, compilation với input/output IDs và lỗi.
- Không chủ động chạy hợp nhất trong lượt audit vì nó có thể gọi provider và gửi digest. Không gửi tin Telegram để chứng minh hệ thống hoạt động.

## Kế hoạch ưu tiên và cổng nghiệm thu

1. **P0 — Khôi phục runtime:** backup trạng thái, dừng đúng collector, xác minh hết writer, quarantine khóa cũ, kích hoạt image mới; giữ nhóm AI active. Nghiệm thu bằng MTProto connected, worker v2, checkpoint tăng, tệp tải thực và hash/preview khớp.
2. **P0 — Tính trung thực trên admin:** tác vụ phải có kết quả thật, một port cố định 59009, trace truy hồi và trạng thái hiện tại. Bản sửa và bộ kiểm thử đã có; browser review được ghi trong Spec 016.
3. **P1 — Cầu archive vào kho được duyệt:** chọn nhóm/khoảng thời gian/nguồn; chính sách opt-out/retention, provenance, khử trùng, quota, bước duyệt. Nghiệm thu một tập mẫu nhỏ bằng số nguồn vào, bản ghi đã xử lý, nguồn bị bỏ và kết quả truy hồi, bảo đảm không lẫn nhóm.
4. **P1 — Phân tích và trích xuất có run record:** nối executor domain thật, phân tích ảnh/OCR/tài liệu/audio theo loại và năng lực model, lưu trạng thái phân biệt unsupported/skipped/failed/succeeded. Không gọi toàn bộ media chỉ để tô xanh dashboard.
5. **P1 — Lab AI end-to-end riêng:** câu hỏi → rewrite → vector → nguồn → context → provider → câu trả lời → đánh giá; mặc định không publish Telegram và không ghi học. Ghi request ID, model, thời gian, nguồn/điểm, lỗi và điều kiện fallback. Thử gửi/ghi học là chế độ riêng có đích/phạm vi rõ ràng.
6. **P1 — Tự động có thể kiểm chứng:** lịch chạy bù, retry/backoff, ngân sách, trạng thái từng nhóm, run ID và kết quả từng bước. Mỗi vòng phải có verifier và điểm dừng; không dùng cờ enabled làm bằng chứng thành công.
7. **P2 — Đồ thị ngữ nghĩa sâu hơn:** entity/topic/message/asset với cạnh có provenance, confidence, ngày ghi nhận và lý do; lọc domain/thời gian, drill-down về nguồn, tìm nút mồ côi/mâu thuẫn. Quan hệ thành viên cần bằng chứng tương tác; không suy ra quan hệ cá nhân từ sở thích.

Không thêm framework, package hay schema trong đợt quan sát này. Các hạng mục cần thay đổi schema, chạy provider hoặc rollout phải có kế hoạch và nghiệm thu cụ thể trước khi kích hoạt.
