# Đề xuất: sửa quy trình trực tiếp trên giao diện

Ngày: 2026-12-16. Nhánh kiểm tra: `master`.
Trạng thái: **APPROVED — người dùng đồng ý phương án B ngày 2026-12-16; đang triển khai**.
Workflow thiết kế: `office-hours`; triển khai theo [Spec 027](../../specs/027-dynamic-workflows/spec.md) vì Spec 026 đã được dùng cho toàn cảnh tri thức.

## Vấn đề và kết quả cần đạt

Người dùng phản hồi: “toàn cảnh & kiểm thử tôi thấy vẫn rất khó hiểu” và “tôi muốn hệ thống có thể dynamic, có thể sửa quy trình mà không phải vào sửa code”.

Kết quả mong muốn: người vận hành mở một quy trình, nhìn thấy đầu vào và kết quả mong đợi, thêm/bớt hoặc sắp xếp các bước hợp lệ, sửa điều kiện và tham số bằng biểu mẫu, chạy thử, rồi áp dụng phiên bản mới. Những thay đổi trong phạm vi các bước được hỗ trợ không cần sửa TypeScript, build hoặc khởi động lại dịch vụ.

Phạm vi đã duyệt gồm cả xử lý dữ liệu và một luồng trả lời văn bản của bot; triển khai tuần tự để từng phần có bằng chứng thực thi.

## Hiện trạng đã đọc trong repo

| Bằng chứng | Ý nghĩa |
| --- | --- |
| `src/admin/web/diagnostics.js`, `renderDiagnostics` | Sơ đồ là HTML viết sẵn; màn hình thể hiện kiến trúc và trạng thái, không phải bộ sửa quy trình. |
| `src/admin/console-data.ts`, `retrieval` | Thử tìm nguồn và đóng gói ngữ cảnh; chủ động bỏ qua sinh câu trả lời, gửi Telegram và ghi học hỏi. |
| `src/admin/action-executor.ts`, `executeAdminAction` | Điều phối bằng các nhánh cố định cho `pull_all`, `index_rag`, `analyze_members`, `extract_domains`, `analyze_archive_member`. |
| `src/admin/action-worker.ts`, `src/admin/action-queue.ts` | Đã có hàng đợi, biên nhận, heartbeat, tiến độ và cơ chế hoãn; có thể tái sử dụng. |
| `src/telegram/ai-query-pipeline.ts`, `createAiQueryPipeline` | Luồng trả lời đang được điều phối trong TypeScript; thay trình vẽ sơ đồ không tự thay đổi luồng này. |
| `specs/016-pipeline-observability/spec.md` | Chẩn đoán hiện hành chủ ý chỉ đọc; phân biệt sẵn sàng, dữ liệu cũ và lượt thực thi mới. |

MCP đồ thị mã nguồn không có trong danh sách công cụ phiên này; các nhận định trên dựa trên đọc nguồn trực tiếp. Không kết luận bao phủ toàn bộ codebase hoặc xác nhận phiên bản đang triển khai từ các bằng chứng này.

## Các phương án

| Phương án | Người dùng sửa được | Tái sử dụng / đánh đổi |
| --- | --- | --- |
| A. Biểu mẫu cấu hình | Bật/tắt bước, tham số và thứ tự trong một số luồng mẫu | Phạm vi nhỏ nhất; tái sử dụng worker. Dễ dùng nhưng hạn chế khi cần nhánh điều kiện và quy trình mới. |
| B. Bộ dựng quy trình tích hợp — đề xuất | Ghép bước có sẵn, nối đầu ra, thêm điều kiện, sửa cấu hình, chạy thử và quản lý phiên bản | Tái sử dụng dịch vụ, quyền và hàng đợi hiện có. Cần bộ thực thi đọc định nghĩa và kiểm tra hợp lệ, sau đó chuyển từng luồng hiện hành sang. |
| C. Nền tảng workflow bên ngoài | Dùng editor và bộ chạy của sản phẩm khác | Có thể có nhiều kiểu bước, nhưng thêm dịch vụ, xác thực, lưu trữ và vận hành. Chưa đánh giá sản phẩm hoặc cài dependency trong phiên này. |

Đề xuất B vì yêu cầu bao gồm thay đổi cách xử lý, không chỉ giá trị cấu hình. Editor dùng các bước nghiệp vụ đã hỗ trợ; thêm một năng lực mới hoàn toàn vẫn cần bổ sung adapter trong code một lần.

## Giao diện đề xuất

Điểm vào chính đổi thành **Quy trình**. Ba vùng rõ mục đích:

1. **Quy trình**: danh sách quy trình, phạm vi nhóm/tài khoản, phiên bản đang áp dụng; chọn một quy trình để sửa bản nháp.
2. **Chạy thử**: nhập câu hỏi hoặc chọn dữ liệu mẫu, xem từng bước đã nhận gì, trả gì và vì sao rẽ nhánh.
3. **Lịch sử chạy**: lượt thực thi, phiên bản, thời điểm, tiến độ, lỗi và thao tác phù hợp để tiếp tục.

Phác thảo nội dung của editor, chưa phải giao diện đã triển khai:

```text
Quy trình: Trả lời từ dữ liệu nhóm     Nhóm: Nhóm đã chọn
Đang dùng: v3                         Đang sửa: bản nháp từ v3

[Nhận câu hỏi] -> [Tìm nguồn] -> [Có bằng chứng?]
                                   Có -> [Soạn câu trả lời] -> [Kết quả]
                                   Không -> [Báo thiếu dữ liệu] -> [Kết quả]

Bước đang chọn: Tìm nguồn
Nguồn tìm kiếm: [Tin nhắn] [Tri thức] [Tài liệu]
Số kết quả tối đa: 10
Phạm vi: Nhóm đã chọn

[Lưu nháp] [Chạy thử] [So sánh với bản đang dùng] [Áp dụng]
```

Tên bước dùng ngôn ngữ nghiệp vụ; thông tin kỹ thuật nằm trong phần chi tiết. Mỗi bước ghi kết quả cụ thể, ví dụ “Tìm thấy 8 nguồn”, “Chưa chạy”, “Bỏ qua vì không có dữ liệu”, thay vì chỉ tô màu. Nhánh không chạy không được tính là thành công.

Cho phép sắp xếp bằng nút và bàn phím, không bắt buộc kéo-thả. Trên màn hình nhỏ chuyển sang danh sách bước và biểu mẫu chi tiết. Có trạng thái đang tải, trống, lỗi, dữ liệu một phần; dữ liệu người dùng nhập được giữ khi lưu thất bại.

## Thiết kế thực thi

### Một định nghĩa dùng cho cả editor và runtime

Luồng đề xuất: **Biểu mẫu/sơ đồ → định nghĩa có phiên bản → kiểm tra hợp lệ → bộ chạy → dịch vụ hiện có → dấu vết kết quả**.

Định nghĩa chứa ID, loại quy trình, phạm vi, phiên bản định dạng, các bước, kết nối và cấu hình có kiểu. Catalog khai báo đầu vào/đầu ra, giới hạn tham số, khả năng chạy thử và tác động của từng bước. UI đọc catalog này; không duy trì một sơ đồ kiến trúc tách rời thực thi.

Phiên bản đầu dùng đồ thị có hướng không chu trình. Có bước điều kiện với phép so sánh khai báo trên trường có kiểu; không cho nhập JavaScript, shell hoặc biểu thức thực thi tùy ý. Các vòng lặp bên trong adapter hiện có vẫn chịu giới hạn của adapter. Kiểm tra thiếu đầu vào, nối sai kiểu, ID trùng, cạnh đứt, chu trình, bước không được hỗ trợ và giới hạn số bước trước khi cho áp dụng.

Một bản nháp có thể còn dang dở nhưng không được chạy hay áp dụng khi có lỗi. Không âm thầm bỏ qua bước không biết.

### Vòng đời và tương thích

- **Nháp → hợp lệ → chạy thử → áp dụng**. Áp dụng chỉ khi kết quả thử thuộc đúng nội dung nháp hiện tại và bộ khả năng hiện tại của worker; sửa nháp làm kết quả thử cũ mất hiệu lực để áp dụng.
- Mỗi lần áp dụng tạo phiên bản bất biến. Mỗi lượt chạy ghim một phiên bản và phạm vi; phiên bản đang chạy không bị thay giữa chừng.
- Worker công bố các loại bước và phiên bản định dạng được hỗ trợ. Admin phải chặn áp dụng khi worker chưa hỗ trợ; môi trường admin/worker khác phiên bản không được báo thành công giả.
- Ghi bản nháp và đổi phiên bản đang dùng theo cơ chế atomic có kiểm tra revision. Khi hai cửa sổ cùng sửa, báo xung đột và giữ nội dung chưa lưu.
- Đề xuất lưu định nghĩa và trạng thái trong vùng nội bộ `.bot/workflows/` qua `SandboxFs`; không cần thay schema SQLite ở bước đầu. Cần xác nhận volume chia sẻ và semantics ghi atomic trên Windows/Docker trước implementation.
- Quay về bản cũ chỉ ảnh hưởng các lượt mới. Không tự đảo ngược tin đã gửi, dữ liệu đã ghi hoặc tác vụ đang chạy.

### Chạy thử, chạy thật và tác động

Chạy thử mặc định chỉ dùng dữ liệu được phép đọc. Bước ghi dữ liệu hoặc gửi Telegram được thay bằng đầu ra dự kiến và ghi rõ “mô phỏng”, không gọi adapter thật. Mô phỏng không được tạo request trong hàng đợi production; trace thử nằm riêng, có giới hạn dung lượng và không lưu secret hoặc toàn bộ nội dung hội thoại mặc định.

Nếu muốn thử sinh câu trả lời thật, người dùng chọn chế độ gọi model, thấy giới hạn lượt/tokens và kết quả chỉ trả về màn hình. Chế độ này tắt công cụ ghi/gửi ở cả giao diện model và bộ thực thi; không chỉ thay nhãn hiển thị. Các adapter hiện vừa gọi model vừa ghi dữ liệu phải được tách phần tính kết quả trước khi hỗ trợ chế độ này. Không thể cam kết mọi bước hiện có đều thử an toàn bằng cách gọi nguyên hàm cũ.

Trạng thái thử gồm **đã chạy thật**, **mô phỏng**, **bỏ qua**, **lỗi**, **bị chặn**. Chạy thử không chứng minh kết quả gửi hoặc ghi thật; nghiệm thu adapter có tác động cần lượt kiểm chứng riêng trong phạm vi được cho phép.

Lượt chạy thật tái sử dụng worker hiện có. Ghi `workflowId`, `version`, `runId`, `stepId`, attempt, thời gian, số lượng đầu vào/đầu ra, lý do bỏ qua và biên nhận. Bước phụ thuộc chỉ tiếp tục khi đầu vào thành công; dừng khi lỗi mặc định. Bước `pull_all` ở trạng thái đang chạy/hoãn phải đợi biên nhận hoàn tất, không coi việc enqueue là hoàn thành.

Retry phải có backoff, giới hạn và hỗ trợ idempotency từ adapter. Không hứa exactly-once cho tác động bên ngoài: nếu mất kết nối sau gửi mà chưa có biên nhận chắc chắn, đánh dấu cần đối soát, không tự gửi lại. Hủy là hợp tác qua cancellation và checkpoint; hành động đã hoàn tất không bị xóa.

### Ranh giới bắt buộc

Quy trình không được cấp quyền mới, sửa danh sách nhóm, bỏ kiểm tra admin, bỏ opt-out, đổi sandbox, đổi nguồn credential hay tự nhập archive vào kho khác. Những kiểm tra này là điều kiện bắt buộc của bộ thực thi, không phải nút có thể xóa khỏi sơ đồ. Model chỉ có thể đề xuất bản nháp trong tương lai; không tự áp dụng thay đổi quy trình.

## Lộ trình có thể kiểm chứng

1. **Spec 026**: chốt phạm vi, catalog và vòng đời phiên bản; có spec/plan/tasks theo constitution hiện có. Chưa bootstrap thêm framework.
2. **Luồng dữ liệu**: editor và bộ chạy thực sự ghép các tác vụ có sẵn. Chỉ hỗ trợ quan hệ phụ thuộc có căn cứ; không mặc định rằng trích xuất tri thức là đầu vào của chỉ mục archive hiện hành. Bản đầu chạy theo thao tác người dùng, chưa tự thêm lịch nền mới.
3. **Luồng trả lời**: chuyển một đường hỏi-đáp từ dữ liệu nhóm qua cùng bộ chạy; hỗ trợ đổi nguồn, giới hạn truy hồi, chỉ dẫn trả lời và nhánh thiếu bằng chứng. Luồng xử lý ảnh, tool loop và học hỏi chỉ ghi là chỉnh sửa được sau khi đã có adapter và kiểm thử tương ứng.
4. **Tự động hóa đã duyệt**: mới nối các trigger/lịch vào quy trình có phiên bản; mỗi lịch phải có cadence, phạm vi, quota, điều kiện dừng và run log. Tái sử dụng scheduler nếu phù hợp.

Mục tiêu hoàn chỉnh gồm bước 2 và 3; hoàn thành editor riêng không được báo là đã đáp ứng yêu cầu dynamic toàn hệ thống.

## Tiêu chí nghiệm thu

- Sửa nguồn tìm kiếm hoặc nhánh thiếu bằng chứng bằng UI, chạy thử và nhìn thấy kết quả thay đổi; không sửa source hoặc restart dịch vụ.
- Thêm/bỏ/sắp xếp bước hợp lệ trong luồng dữ liệu làm thay đổi thứ tự dịch vụ thực sự chạy; dịch vụ chỉ được gọi theo version đã ghim.
- Graph hỏng bị chặn với thông báo chỉ rõ bước cần sửa. Cả UI và backend đều kiểm tra hợp lệ.
- Chạy thử không gửi Telegram, không ghi tri thức/hồ sơ và không tạo job thật; test spy vào adapter thực để chứng minh.
- Bản nháp không tác động lượt thật; hai cửa sổ sửa xung đột không ghi đè âm thầm; worker không tương thích không nhận phiên bản mới.
- Áp dụng/quay lại bản cũ, restart worker, retry và hủy đều giữ đúng biên nhận và không tạo lại tác động đã xác nhận.
- Phạm vi nhóm, opt-out, nguồn còn hiệu lực, authorization và sandbox tiếp tục được kiểm tra khi thực thi.
- Kiểm tra trình duyệt desktop/mobile và bàn phím: người vận hành tìm được bản đang dùng, sửa một bước, thử, đọc lỗi và áp dụng mà không cần xem mã nguồn.

## Kiểm chứng cho bản đề xuất

Đã đọc mã nguồn và các spec được dẫn ở trên. Kiểm thử nền: `node node_modules/vitest/vitest.mjs run tests/admin-observability.test.ts tests/admin-action-worker.test.ts` đạt **22/22 tests, 2/2 files** ngày 2026-12-16. Đây là kiểm chứng hành vi hiện có, không phải kiểm thử engine đề xuất.

Riêng đề xuất workflow chưa thay đổi mã chạy, DB, auth hoặc config production; chưa deploy hoặc commit. Chưa có prototype trình duyệt hay bằng chứng UX của thiết kế workflow mới. Chưa so sánh trực tiếp sản phẩm workflow bên ngoài; không đưa ra khẳng định về khả năng của sản phẩm cụ thể. Yêu cầu bổ sung trong cùng phiên về mức zoom 3D được xử lý riêng trong Spec 025, không phải implementation workflow động.

## Cần chốt

Chọn A (biểu mẫu cấu hình giới hạn), B (bộ dựng tích hợp, đề xuất), hoặc C (đánh giá nền tảng ngoài trước). Khi chọn B, dùng phạm vi cả dữ liệu và trả lời làm đích đến, với các mốc nghiệm thu tuần tự nêu trên.
