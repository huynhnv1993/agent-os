# Kế hoạch phần còn lại và triển khai đợt 12

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](code-wave14.md).

**Lịch sử đợt 13:** **22/33 task hoàn tất cục bộ, 11 task mở.** T029 đã triển khai DNS pinning; phần context đang chạy của T021 và source accounting của T026 có regression. [Báo cáo](code-wave13.md); [hợp đồng cần chốt](pending-decisions.md) cho phần persistence/provider/evaluation. Kết quả đợt 12 bên dưới là lịch sử.

Ngày 15/12/2026. Chỉ thị hiện hành: **“lập kế hoạch và triển khai luôn”**, tiếp nối báo cáo nêu rõ các hạng mục quyền, correction/vault, metadata, DNS và evaluation còn mở. Phạm vi duyệt triển khai đợt này là thay đổi code và kiểm thử cục bộ. Bot tiếp tục dừng; migration dữ liệu thật, package/model mới, cấu hình production và deploy chưa thực hiện.

## Trình tự và nghiệm thu

| Thứ tự | Tasks | Thiết kế / đầu ra | Nghiệm thu |
|---|---|---|---|
| 1 — triển khai đợt 12 | T004 | `delete_rule` có metadata explicit intent, bị ẩn với member và kiểm lại role/intent tại executor, kể cả gọi trực tiếp không có scope | Member không xóa; admin/owner đúng intent xóa trong scope hợp lệ; thiếu/khác intent bị chặn; audit và outcome đúng |
| 2 — triển khai đợt 12 | T006, một phần T007 | Một write gate dùng chung cho ingest, evaluate(actualMetrics) và collector. Shared chỉ owner hoặc plugin do server cấu hình, có URL nguồn; private giữ hành vi hiện tại. Kiểm lại manifest sau bước async | Matrix role × scope × hai action; direct handler không vượt gate; collector có nguồn được ghi, thiếu nguồn/sai manifest bị chặn; không mutation/score khi denied |
| 3 — triển khai đợt 12 | một phần T021 | Đối chiếu version/lifecycle trước khi lưu embedding sau await; chặn promotion của asset retired | Embedding cũ không ghi đè phiên bản mới; positive control lưu đủ ba vectors; retired không được sao chép; asset hợp lệ vẫn promote |
| 4 — thiết kế tiếp | T021, T024, T025 | Provenance của bản sao vault; invalidation generation đang chạy; metadata message/topic/reply/artifact đồng nhất; receipt/task recovery | Chốt identity/version, quyền đọc, TTL, migration/rollback trước thay persistence; fixture restart không lấy nhầm nguồn hoặc gửi lặp |
| 5 — thiết kế tiếp | T026, T029 | Source-level dedupe/conflict handling và transport pinning giữ TLS hostname/redirect/byte cap/deadline | Controlled transport, không truy cập mục tiêu ngoài; mọi hop dùng địa chỉ đã duyệt; nguồn sao chép không tăng corroboration |
| 6 — chất lượng và phát hành | T018, T022, T030–T033 | Review nguồn/family của corpus; blind model comparison, learning transfer, model decision và convergence | Đúng mẫu số/holdout; không dùng mock để kết luận chất lượng; human review và release/runtime gates có bằng chứng riêng |

## Ma trận quyền áp dụng đợt 12

| Thao tác | Member | Admin nhóm | Owner | Collector do server gọi |
|---|---|---|---|---|
| Khám phá/xóa rule nhóm | Không | Có, intent tường minh | Có, intent tường minh | Không áp dụng |
| Xóa rule global qua private context | Không | Không | Có, intent tường minh | Không áp dụng |
| Ghi observation group-private | Giữ quyền hiện hữu | Giữ quyền hiện hữu | Có | Có, validation hiện hữu |
| Ghi observation shared bằng dữ liệu action | Không | Không | Có, URL nguồn mới bắt buộc | Không nhận actor flag từ action |
| Backfill/fetch observation shared | Chỉ kích hoạt đọc/collector hiện hữu | Như member | Có | Plugin từ registry server, khớp manifest hiện hành và có URL nguồn |
| Đọc/chấm bằng observation đã lưu | Có trong chat hiện tại | Có | Có | Không áp dụng |

Discovery không biểu đạt scope từng domain nên vẫn có thể giới thiệu analytics actions cho member; write gate quyết định sau khi resolve manifest. `evaluate_predictions` thêm `sourceUrl` tùy chọn ở action contract, bắt buộc khi owner gửi actualMetrics vào shared. Cột DB hiện có đủ; không migration. Thiếu nguồn mới không dùng lại nguồn cũ.

D1 đã chốt official CLI/API/bridge; T007 còn kiểm chứng credentials/runtime và chính sách promotion dựa transfer trước release. T021 chưa được xem hoàn tất chỉ nhờ hai guard mới. Không thêm framework, model hay database.

## Kiểm chứng và rollback

- [Snapshot đầu đợt](code-wave12-baseline.json) giữ toàn bộ sửa từ trước.
- Test handler/executor thật với fake actor/provider, SQLite/files tạm. Bổ sung positive controls và stale-after-await cases.
- Chạy scoped authorization/analytics/cognitive/pipeline suites, typecheck/build; đối chiếu hash, docs và bot state.
- Chỉ rollback phần diff đợt 12 sau review; không xóa dữ liệu hoặc dùng Git reset trong workspace đang có nhiều thay đổi.

Kết quả thực thi sẽ ghi tại [verification](verification.md); task chỉ tick khi đủ bằng chứng đúng phạm vi.

## Kết quả thực hiện đợt 12

Ba bước 1–3 đã triển khai cục bộ: T004/T006 hoàn tất; phần guard của T021 và ma trận/collector của T007 đã có, nhưng hai task này vẫn mở. **21/33 task hoàn tất, 12 còn mở.** [214/214 scoped tests](code-wave12-tests.json), typecheck và build đạt. [Báo cáo code](code-wave12.md) ghi rõ giới hạn và bằng chứng; [scope check](code-wave12-scope.json) bảo toàn các sửa trước.

Bước tiếp theo là chốt T007 và contract của bước 4 (T021/T024/T025), sau đó thực hiện bước 5 và đánh giá bước 6. Việc cần thay persistence/production hoặc lựa chọn provider chưa được coi là đã hoàn tất. Bot giữ dừng cho đến khi có yêu cầu bật lại.
