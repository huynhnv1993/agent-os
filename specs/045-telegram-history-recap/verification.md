# Kiểm chứng tóm tắt lịch sử Telegram

## Nguyên nhân và cách tái hiện

Đưa một phản hồi có duy nhất lệnh `search_history`, từ khóa chỉ gồm một dấu cách, `limit=15` và `maxBytes=24576` vào `parseAiEnvelope`. Trên ảnh Docker đang chạy khi kiểm tra, kết quả có 0 hành động và phần trả lời y hệt chuỗi đầu vào. Từ khóa mất hết nội dung khi loại khoảng trắng. Nhánh dự phòng đã coi toàn bộ lệnh sai định dạng là văn bản gửi cho người dùng.

Bản build mới trả thông báo an toàn và 0 hành động. Chỉ nhận một đối tượng hoàn chỉnh, có thể nằm trong một khối Markdown. Từ chối lệnh lẫn trong ví dụ, mảng, dữ liệu bị cắt hoặc nhiều khối. Văn bản thông thường và JSON không liên quan vẫn đi qua.

## Kiểm tra luồng

- Dùng đánh giá ngữ nghĩa hiện có để chọn yêu cầu hiện tại hoặc tin được trả lời trực tiếp. Đối chiếu số lượng với văn bản của người yêu cầu. Nếu bỏ sót và gặp lệnh tìm kiếm rỗng ở bước đầu, chỉ đánh giá lại tối đa một lần khi còn thời gian và có bằng chứng về số lượng.
- Tìm kiếm từ khóa trả tối đa 15 kết quả theo độ liên quan. Luồng tổng hợp lựa chọn tối đa 500 vị trí theo mã Telegram giảm dần, rồi gửi nội dung theo thứ tự thời gian. Giới hạn dữ liệu nguồn là 24.576 byte. Giới hạn quét là 30 tệp, 10.000 dòng và 2 MiB, đồng thời tuân thủ giới hạn đọc từng tệp của sandbox.
- Kiểm tra cục bộ với mốc thật và cơ sở dữ liệu mở chỉ đọc cho 100 mã tin trước yêu cầu gốc. Có 97 tin đủ điều kiện và 3 mã có phiên bản mâu thuẫn. Không dùng thứ tự ghi tệp để đoán bản mới hơn. Không chèn tin cũ hơn để bù. Kiểm tra này dùng số lượng và mốc đã biết, chỉ kiểm chứng bộ đọc và khâu chuẩn bị dữ liệu.
- Kiểm thử đầu cuối dùng mô hình và Telegram giả lập. Bao gồm 100 tin liên tiếp, thay đổi số lượng, phạm vi chủ đề, người dùng rút quyền, dừng yêu cầu, phản hồi chứa lệnh, dịch vụ lỗi và giao tin chưa xác nhận. Không cấp công cụ cho bước tổng hợp.

## Lệnh kiểm tra

```powershell
npm run typecheck
npm run build
npm test -- tests/action-schema.test.ts tests/turn-assessment.test.ts tests/history-evidence.test.ts tests/e2e-ai-pipeline.test.ts tests/reply-guard.test.ts
docker compose config --quiet
```

Đạt 363 kiểm thử trong 22 tệp, gồm các kiểm thử liên quan đến provider, quyền, chat quản trị và quy trình. Các kiểm thử tự động dùng dịch vụ giả lập.

## Triển khai ngày 17/12/2026

Chủ máy đã duyệt thay container và yêu cầu trả lời lại trong nhóm. Đã giữ image cũ với tag `cuc-suc-agent-os:pre045-8eef56f3b605`, build service `bot`, kiểm tra bộ phân tích trong container cách ly và thay duy nhất service đó bằng image `8e7273f37b9c`. Docker báo healthy, MTProto hoạt động, không có lần tự khởi động lại ở thời điểm kiểm tra.

Phát lại yêu cầu đã lưu bằng các module trong container mới. Model đang dùng chọn đúng 100 tin và mốc tin gốc ngay lần đánh giá đầu tiên. Bộ đọc dùng 97 tin, bỏ qua 3 bản mâu thuẫn. Đã đối chiếu và rút gọn bản nháp, kiểm tra lại quyền gửi, nhóm, nội dung và mốc trả lời trước khi gửi một lần. Telegram trả biên nhận khớp nhóm, bot, tin được trả lời và văn bản. Nhật ký có một lần giao thành công. Đây là lần trả lời lại có người duyệt, chưa kiểm tra bằng yêu cầu mới đi qua vòng nhận tin tự động.
