# T023 — Bằng chứng khả năng theo thao tác

Ngày 15/12/2026. Hoàn thành implementation và kiểm chứng offline cho T023; xem [verification](verification.md). Hợp đồng này không chứng nhận provider thật đang hoạt động hoặc nâng chất lượng model.

## Hợp đồng

Mỗi capability có `operation`, `status`, `checkedAt`, `expiresAt`, `evidence`. Năm trạng thái là `available`, `unsupported`, `unconfigured`, `degraded`, `unknown`. Snapshot do adapter/application tạo, không lấy từ câu trả lời bot, RAG hay nội dung lỗi do model sinh. Không lưu prompt, URL, credential, tên người dùng hoặc raw error body vào metadata.

| Bằng chứng | Trạng thái |
|---|---|
| Chưa kiểm tra thao tác | unknown; checkedAt=null |
| Adapter hiện tại không implement thao tác | unsupported; adapter_unsupported |
| Thiếu dependency/key bắt buộc theo config của instance | unconfigured; configuration_missing |
| Thao tác kết thúc và artifact được lưu thành công | available; execution_succeeded |
| HTTP 404/405/501 thật từ endpoint thao tác | unsupported; endpoint_unsupported, có TTL |
| HTTP 429 thật | degraded; rate_limited |
| HTTP 5xx khác | degraded; service_unavailable |
| HTTP 401/403 thật | degraded; access_rejected |
| Request bị từ chối hoặc lỗi không có HTTP status tin cậy | unknown; request_rejected hoặc unverified_result |
| Bằng chứng execution quá 5 phút | unknown; expired, giữ thời điểm kiểm tra cũ |

`available` xác nhận một lần thực thi gần đây, không bảo đảm lần tới thành công, chất lượng ảnh đúng yêu cầu, quyền thực thi hay Telegram delivery. `unsupported` từ HTTP cũng có hạn dùng; không biến lỗi endpoint tạm thời thành kết luận vĩnh viễn về nhà cung cấp. Chính sách retry/timeouts của adapter giữ nguyên.

## Luồng dữ liệu

ImageGeneratorService giữ hai trạng thái riêng cho `generate_photo` và `edit_photo`. `/health` và chat generation không cập nhật hai trạng thái này. HTTP status được truyền bằng typed error ở transport; chuỗi “HTTP 404” trong model text không đủ để phân loại endpoint. Output rỗng/không hợp lệ không đạt available. Sai đường dẫn ảnh hoặc thiếu prompt bị chặn trước thao tác, không ghi đè bằng chứng provider trước đó.

Config được chụp theo instance; tạo lại service xóa evidence RAM. Thành công khi dùng model override không được gán cho model mặc định. Việc đọc snapshot, catalog hoặc discover_tools không gọi mạng và không probe mất phí.

Catalog vẫn liệt kê schema theo policy hiện hữu, kèm snapshot khi có. Công cụ chưa có adapter evidence mang nghĩa unknown/checkedAt=null; không suy ready từ việc có tên trong catalog. `discover_tools` giữ output là mảng JSON schema, bổ sung trường `x-operation-capability`. `availableActions` vẫn chỉ là quyền mở schema trong lượt, không phải trạng thái available của runtime.

Pipeline đưa evidence vào prompt ban đầu và cập nhật sau execution trước lượt synthesis. Các đường greeting, bot-to-bot không có quyền tool và scheduled generation nhận cùng thông tin khả năng mà không được cấp thêm quyền. Adapter đang có instrumentation chi tiết là image generation/editing; các thao tác khác vẫn unknown cho đến khi có bằng chứng riêng. Không thêm public tool mới hoặc dependency.

## Kiểm chứng và giới hạn

[Scoped suite](capability-tests.json) có 77/77 test trong 6 file, gồm 11 capability tests và một integration pipeline mới. Fixture dùng adapter/transport thật với fetch giả, artifact synthetic trong thư mục tạm và executor thật. Bao phủ healthy process + edit 503, endpoint 404, rate limit, auth failure, request rejection, config thiếu, readiness theo từng operation, TTL/restart, model override, lỗi input local, role-filtered discovery, metadata không chứa canary và refresh trước synthesis.

Các snapshot/expected output chứng minh wiring và lifecycle của evidence. Chúng không đo xác suất model tuân thủ guidance hoặc cung cấp phép thử mạng thật. Các gate human/model/holdout của T018/T031 vẫn mở. Không đọc key thật, thay provider/config, cài package, gọi Telegram, start container hoặc deploy.
