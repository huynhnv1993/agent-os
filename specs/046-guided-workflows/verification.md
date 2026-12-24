# Kiểm chứng Quy trình theo mục tiêu

Ngày 17/12/2026 · Đạt 276/276 kiểm thử trong 9 tệp, kiểm tra kiểu, build, cú pháp JavaScript và kiểm tra diff.

## Cách chạy

Từ thư mục gốc, dùng Node và các gói đã có trong dự án. Với [kịch bản trình duyệt](browser-qa.ts), đặt `PLAYWRIGHT_MODULE` tới tệp `index.mjs` của Playwright nếu module nằm ngoài dự án. Dùng Chromium có sẵn. Đặt `SCREENSHOT_DIR` tới một thư mục có sẵn để nhận ảnh, hoặc dùng thư mục tạm mặc định.

```powershell
npm run typecheck
npm run build
node --check src/admin/web/app.js
node --check src/admin/web/workflows.js
node --check src/admin/web/workflow-guide.js
git diff --check
npm test -- tests/dynamic-workflows.test.ts tests/dynamic-workflows-integration.test.ts tests/turn-assessment.test.ts tests/e2e-ai-pipeline.test.ts tests/admin-console.test.ts tests/admin-action-worker.test.ts tests/admin-archive-rag.test.ts tests/reply-guard.test.ts tests/admin-model-settings.test.ts --no-file-parallelism
node --import tsx specs/046-guided-workflows/browser-qa.ts
```

## Phạm vi kiểm chứng

- Năm mẫu đi qua cùng bộ kiểm tra và thực thi. Thay đổi ngưỡng, lời nhắn, nguồn tìm kiếm và thứ tự bước có tác dụng trong lần thử. Kiểm tra cả lỗi đọc, thiếu trích đoạn và quy trình dữ liệu rỗng.
- Ví dụ giả lập không tìm tin, lưu nháp, gọi AI, tạo lượt hay cấp quyền áp dụng. Mô phỏng kiểm tra bản lưu, chỉ tìm trên kho khi có bước tìm nguồn. Câu hỏi mô phỏng không nằm trong lịch sử. Thử câu trả lời với AI lưu nội dung trả lời trong lịch sử quản trị của nguồn.
- Câu tra cứu cần phù hợp với mục tiêu và có trích dẫn nằm trong câu hỏi hiện tại. Kiểm tra đường đi mặc định cho tin trả lời, chuyển tiếp, ảnh, yêu cầu chưa rõ và tóm tắt theo số tin. Kiểm tra bản ghim, quyền gửi, tắt tiếng, chặn dữ liệu lệnh và trường hợp thiếu biên nhận.
- Chromium dùng máy chủ HTTP cục bộ, kho tạm và truy hồi nội bộ. AI, Telegram và tác vụ thu thập được giả lập. Kiểm tra bàn phím, giao diện sáng và tối, chiều rộng 375, 768 và 1440 px. Đạt 12 kiểm tra bố cục không tràn ngang, 14 hộp xác nhận, không phát hiện lỗi JavaScript hay yêu cầu từ trang ra ngoài máy.
- Đã thử thêm, đổi thứ tự và bỏ bước, đặt ngưỡng vượt giới hạn, bật và tắt bản thử, quay về phiên bản trước, đổi nhóm, hai tài khoản cùng nhóm, hủy lượt, dịch vụ kết nối lại và xung đột giữa hai cửa sổ. Mô phỏng thiếu kết quả hiển thị thông báo đã cấu hình, lỗi đọc nguồn chặn áp dụng, đủ kết quả chỉ mô tả bước gọi AI.

## Kiểm tra sau triển khai Docker

Ngày 17/12/2026 lúc 21 giờ 23 (UTC+7), container `cuc-suc-bot` khởi động với image `cuc-suc-agent-os:latest` (`6bbae3232438`). Image trước đó được giữ ở `cuc-suc-agent-os:pre-workflows-v2-20261217-211851` (`8e7273f37b9c`).

- Khi kiểm tra, Docker báo `healthy`, số lần khởi động lại bằng 0, chính sách `unless-stopped`. [Trang quản trị](http://127.0.0.1:59009/#workflows) trả HTTP 200 qua cổng chỉ mở trên máy cục bộ.
- Đối chiếu SHA-256 trong container với bản dựng tại máy cho kết quả khớp 16/16 tệp, gồm 4 tệp giao diện và 12 tệp JavaScript đã biên dịch liên quan đến xử lý quy trình.
- Tại thời điểm kiểm tra, `.bot/maintenance/action-worker.json` được cập nhật cách đó khoảng 2 giây, báo `group-workflows-v2`, `model=true` và dịch vụ đang chạy. Tệp `.bot/heartbeat.json` của bot báo `mtprotoOk=true`. Hai tệp phản ánh hai trạng thái riêng.
- Chromium mở đủ 4 thẻ và 5 mẫu trên trang đang chạy. Hai yêu cầu đọc quy trình dữ liệu và trả lời đều trả HTTP 200 theo đúng phạm vi, dịch vụ sẵn sàng. Không phát hiện lỗi JavaScript hoặc tràn ngang trên màn hình 375 và 1440 px. Phiên kiểm tra này chỉ đọc dữ liệu.

## Giới hạn

- Số kết quả là số mục tìm được. Nguồn có thể lặp và trích đoạn còn bị giới hạn độ dài. Mốc kho và chỉ mục chỉ phản ánh siêu dữ liệu sẵn có. Thử chọn luồng trong admin dùng câu hỏi độc lập. Chưa đo độ chính xác với mô hình hoặc ngữ cảnh nhóm thật.
- Cần dịch vụ hỗ trợ `group-workflows-v2` để chạy, áp dụng hoặc bật lại phiên bản. Sau cập nhật, kiểm tra trạng thái Docker, heartbeat, trang Quy trình và phạm vi nhóm. Việc cập nhật dịch vụ không tự chọn hoặc bật mẫu.
- Lần triển khai và kiểm tra này chưa bật mẫu cho nhóm thật, chưa gọi thử mô hình thật và chưa gửi tin Telegram. Trạng thái sẵn sàng của dịch vụ không xác nhận chất lượng câu trả lời.
