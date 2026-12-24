# T028 — Đo thời gian và thiết kế ngân sách từ đầu lượt

Ngày 15/12/2026. Implementation đo cục bộ; chính sách queue/deadline bên dưới là đề xuất, chưa bật production.

## Baseline đã xác nhận từ source

- `commands.ts` xếp chuỗi Promise theo chat, không có giới hạn độ dài/tuổi queue. Một lượt chậm giữ các lượt sau; media queue riêng.
- `ai-query-pipeline.ts` chỉ bắt đầu `pipelineStartMs` sau dequeue; `turnStart` và tool deadline bắt đầu sau prefetch/RAG/assessment. Vì vậy budget ReAct hiện không bao gồm những giai đoạn đó hoặc queue wait.
- Timing stage cũ chỉ gán sau vòng ReAct, một số phép cộng sau await: lỗi có thể không được phản ánh trong phân rã. Không dùng các số này làm end-to-end baseline.
- `LocalMlCoordinator` serialize admission/eviction/release. Busy capacity fail-fast; signal được kiểm tra khi đến đầu queue và sau reconcile, chưa hủy ngay một pending callback. Native load/dispose có thể không hỗ trợ abort.

Đây là baseline code và fixture, chưa phải phân bố latency provider/Telegram thật. Không suy SLO hoặc số slot production từ thời gian Vitest.

## Implementation đã nối vào luồng thực

`TurnTiming` dùng `performance.now()`; bắt đầu khi handler nhận chat/user hợp lệ. Admission trước queue, thời gian queue, preparation, prefetch, retrieval, assessment, generation, authorization, tools, validation, delivery và finalize tách riêng. Phase lồng nhau tạm dừng phase cha: assessment trong cognitive retrieval không cộng hai lần. `finally` ghi cả thời gian khi throw. Snapshot terminal chỉ đóng một lần và trả bản sao.

Pipeline ghi một timing sample cùng terminal outcome hiện có. Lượt bị cooldown/mute từ chối trước enqueue không được tính như lượt xử lý thành công hay failure model. Tổng đo đến terminal finalization, gồm công việc được await sau delivery; không phải chỉ time-to-first-token hoặc receipt latency. Publication bên trong executor thuộc tools; delivery riêng là gửi final/fallback của pipeline, tránh đếm trùng.

`MetricsStore` giữ tối đa 100 timing sample toàn process, lọc theo chat khi thống kê. Báo p50/p95 nearest-rank, số mẫu và failure; missing phase không bị biến thành 0ms. Không mẫu thì percentile null. Cửa sổ bị mất khi restart và không đại diện toàn bộ lịch sử. API `getTurnTimingStats` trả breakdown; `/stats` với infra details hiển thị tổng và queue P95. Phân rã legacy được giữ với nghĩa cũ, không dùng lẫn khi so baseline mới.

Coordinator đo riêng thời gian đợi admission lock, kể cả acquire bị hủy/từ chối khi tới lượt. `getAdmissionTimingStats` có pending count, p50/p95 và sample count. Đo không đổi admission, RAM cap, lease hay dispose semantics. Thời gian tải/suy luận native vẫn nằm trong phase gọi chúng, chưa có RSS/native per-model profiler.

Timing mới ở bộ nhớ; không thêm field vào JSON snapshot metrics, không thay DB schema, audit shape, environment hoặc persistence. Build không bật bot.

## Thiết kế cần duyệt trước khi áp dụng policy

1. **Một deadline cho lượt đã nhận:** tạo từ monotonic accepted-at và budget đã chọn; queue/preparation/prefetch/assessment cũng tiêu thụ budget. Mọi phase nhận `remainingMs`, không reset sau retry, failover hoặc tool round. Timeout child = min(provider cap, remaining minus reserve). Reserve cho synthesis/delivery phải có số liệu và phương án fallback không gọi model khi đã cạn.
2. **Queue có trần và hủy:** thay Promise-chain bằng FIFO entry có ID, chat/topic/user, acceptedAt, deadline, signal, state và completion promise. Admission kiểm cả per-chat/global cap trước nhận. Chưa đủ dữ liệu để chọn cap production; thí nghiệm dev so per-chat 1/2/4 pending trên cùng arrivals và service snapshot, rồi lựa chọn dựa trên age/P95, admission rejection và bộ nhớ. Không gộp task khác người hoặc tự bỏ side effect đang chạy.
3. **Trạng thái:** queued → running → completed/failed/cancelled/expired. Expired/cancelled khi còn queued phải được gỡ, settle đúng một lần, không bắt đầu model/tool; hủy trong running truyền signal tới provider/transport có hỗ trợ. Một lượt lỗi không làm hỏng tail của chat. Stop/cancel chỉ tác động task có cùng quyền/scope.
4. **ML lock:** pending admission mang signal/deadline, có thể bỏ entry trước bắt đầu. Khi native operation không abort được, đánh dấu cancel-requested, ngừng bước tiếp theo và giữ reservation đến khi native promise settle; không giải phóng lease sớm để tạo hai tải đồng thời vượt cap. Reconcile/release phải luôn chạy.
5. **Side effect:** timeout hoặc cancel trong send không đồng nghĩa chưa gửi. Giữ receipt/unknown outcome hiện có, không tự retry publish. Không kéo dài deadline vì đã gửi một phần. Terminal verifier và một terminal record vẫn bắt buộc.
6. **Triển khai policy:** chỉ nối queue/deadline mới sau khi có phê duyệt hành vi và baseline thật có phép. Không dùng `Promise.race` đơn thuần để tuyên bố đã hủy subprocess/native work. Không tăng timeout/RAM/model count để che queue.

## Verifier và cổng phát hành

Đã kiểm bằng real pipeline/store/coordinator với provider, Telegram và clock giả: queue 500ms, prefetch 50ms, retrieval 40ms, assessment 70ms, generation 100ms, delivery 30ms tạo tổng 790ms; không đếm assessment hai lần. Đây là fixture đo lường, không phải benchmark production. Failure prefetch/generation/tools/delivery vẫn ghi timing/outcome; pending ML cancellation không nhận lease; process-local window không được persist.

Verifier khi nối policy sau duyệt: queued deadline, queued cancel, running provider abort, non-abortable native cleanup, same-chat order sau failure, global/per-chat overload, final reserve, timeout với partial receipt, một terminal record/entry và không mutation sau terminal. Replay cùng arrivals/source/tool budget, báo accepted/rejected/expired/cancelled/failures thay vì bỏ mẫu lỗi. Đo queue/service/end-to-end p50/p95 và provider calls/token/cost; provider thiếu usage ghi unavailable.

T028 hoàn tất khi instrumentation và thiết kế trên có scoped verification. SC-006/release vẫn cần baseline/provider thật, quality trade-off và phê duyệt policy; không coi T028 hoặc test pass là đã enforce end-to-end deadline/bounded queue.
