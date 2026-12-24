# Vận hành kho Telegram theo tài khoản

Ngày: 15/12/2026. Mã mới chưa triển khai vào container đang chạy.

## Phạm vi
Thu thập các basic group/supergroup mà tài khoản MTProto đã tham gia và được chính sách nhóm cho phép, kể cả khi bot vắng mặt. Bao gồm nhóm đã archive trong Telegram. Không tham gia nhóm mới; không đọc DM hoặc broadcast channel. `DISABLED_GROUP_IDS` luôn có ưu tiên cao nhất; giữ nguyên nhóm **AI khắp mọi nơi** trong danh sách này. `ALLOWED_GROUP_IDS` không rỗng tiếp tục giới hạn phạm vi. Không gửi tin nhắn hay đánh dấu đã đọc.

Không thể lấy lại tin đã xoá trước khi thu thập, lịch sử bị ẩn, phiên bản chỉnh sửa xảy ra khi offline, hay tệp không còn được Telegram cung cấp. Nội dung bị bảo vệ không được tải vòng qua hạn chế. Các kiểu media không có tệp tải trực tiếp được lưu payload/metadata. Ảnh lưu bản lớn nhất Telegram cung cấp, không khẳng định là ảnh gốc trước khi Telegram nén.

## Cấu hình đề xuất để duyệt
Đã có sẵn MTProto credentials trong môi trường hiện hành; không đưa chúng vào tài liệu hoặc log. Giữ nguyên session và các nhóm bị tắt.

```dotenv
ACCOUNT_ARCHIVE_ENABLED=true
ACCOUNT_ARCHIVE_INTERVAL_SECONDS=60
ACCOUNT_ARCHIVE_CYCLE_SECONDS=120
ACCOUNT_ARCHIVE_PAGE_SIZE=100
ACCOUNT_ARCHIVE_PAGES_PER_GROUP=2
ACCOUNT_ARCHIVE_GROUPS_PER_CYCLE=10
ACCOUNT_ARCHIVE_MAX_FILE_MB=500
ACCOUNT_ARCHIVE_MEDIA_MB_PER_CYCLE=512
ACCOUNT_ARCHIVE_MEDIA_FILES_PER_CYCLE=20
ACCOUNT_ARCHIVE_MIN_FREE_MB=1024
```

Mặc định trong mã và tệp example là **tắt**. Giá trị MB ở đây là MiB. Giới hạn bytes/chunk tránh nạp toàn bộ video vào RAM; một chunk mạng tối đa 256 KiB có thể vượt ngân sách chu kỳ trước khi bị từ chối ghi. Giới hạn thời gian là mềm, kiểm tra giữa các tác vụ; RPC hoặc tệp đang tải có thể làm chu kỳ dài hơn. Sau mỗi chu kỳ đợi tối thiểu 60 giây; flood wait của Telegram có thể dài hơn. Không xem lịch này là cam kết hoàn tất toàn bộ lịch sử trong một thời gian cố định.

Chọn đúng **một** chế độ ghi archive cho cùng tài khoản/workspace:

1. Khuyến nghị khi bot đang chạy: đặt `ACCOUNT_ARCHIVE_ENABLED=true` rồi triển khai/restart ứng dụng theo quy trình đã duyệt. Archive dùng chung kết nối MTProto của bot, không tạo một phiên Telegram thứ hai.
2. Chế độ chỉ thu thập: sau khi build, `npm run archive`. Lệnh này bật archive trong runner headless dù biến enabled là false; yêu cầu `MTPROTO_ENABLED=true` và credentials đã cấu hình. Runner này không khởi động Bot API polling, không ghi transcript/RAG cũ. Không chạy thêm runner này khi bot đã bật archive cùng tài khoản. Việc giám sát/restart process dùng supervisor hiện có, không mở thêm cửa sổ UI.

`npm run observe` cũ vẫn tồn tại; không dùng nó thay archive khi cần bản gốc đầy đủ. Không kết hợp `--archive` với các cờ one-shot sync/media cũ. Runner headless vẫn dùng cấu hình ứng dụng chung, gồm yêu cầu bot token hiện có; token không được dùng để xác định quyền đọc nhóm của tài khoản.

## Bố trí và phân tích
```text
workspace/.bot/account-archive/<account-id>/
  writer.lock
  status.json
  runs/<time>-<run-id>.json
  groups/m<absolute-chat-id>/
    group.json
    checkpoint.json
    coverage.json
    error.json                       # lỗi gần nhất nếu có
    messages/<message-id>/
      current.json                   # bản mới nhất đã quan sát, kèm phân tích
      versions/<sha256>.json          # nguyên văn, payload và phân tích từng phiên bản
      deleted.json                   # tombstone, không xoá bản đã lưu
    media-jobs/<message-id>-<hash>.json
    media/<message-id>-<hash>.bin
```

Các đường dẫn `.bot/` bị chặn khỏi lệnh đọc/ghi/chia sẻ file thông thường của người dùng và AI. Tên tệp gốc chỉ là metadata; không dùng tên nhận từ Telegram làm đường dẫn. File `.bin` không được tự thực thi hoặc mở bằng parser. Đây là **cô lập logic và cách ly tệp**, không phải quét antivirus, mã hoá ổ đĩa hay sandbox phần mềm độc hại.

Ranh giới này không ngăn owner hoặc tiến trình CLI có quyền đọc filesystem trên host truy cập thư mục. Các provider CLI hiện có dùng working directory trong sandbox; nếu đổi sang provider có công cụ đọc file thì phải đánh giá lại quyền nhìn thấy archive hoặc tách storage bằng ranh giới hệ điều hành. Kiểm tra runtime ngày 15/12/2026 cho thấy provider đang chọn là `openai-compatible`; mã archive không gọi provider đó.

Phân tích hiện hành hoàn toàn cục bộ: số ký tự/từ, top từ khoá, liên kết và loại media, tham chiếu đường dẫn nguồn của từng revision. Không gọi LLM, OCR, speech-to-text, nhận diện khuôn mặt hoặc công cụ khác. Không tự nhập vào RAG, hồ sơ thành viên hoặc tri thức chung. Phân tích ngữ nghĩa ảnh/âm thanh/video và tìm kiếm giao diện là các bước tiếp theo cần chốt riêng.

## Theo dõi và phục hồi
- `status.json`: lần chạy gần nhất, số nhóm đã xét, số byte media, lỗi gần nhất, thời điểm retry, số sự kiện live không lưu được và số thông báo xoá không rõ nhóm. `lastError` giữ lỗi gần nhất; xem thời gian, `groupErrors` và run log để biết lần chạy sau đã phục hồi hay chưa. Không log nội dung chat/credentials.
- `checkpoint.json`: lịch sử cũ, mốc catch-up và lượt quét media độc lập. `historyComplete=true` chỉ nói đã gặp trang lịch sử rỗng từ Telegram. Không phải chứng nhận thu đủ toàn bộ dữ liệu từng tồn tại.
- `coverage.json`: tiến độ và trạng thái media trong phần quét có giới hạn của chu kỳ; **không phải tổng đếm toàn bộ kho**. Đọc các media-job để xác định từng tệp còn thiếu.
- Media lỗi giữ job và thử lại với backoff tối đa một giờ; tệp quá lớn ghi `file-limit`. Tăng giới hạn rồi chờ retry khi được duyệt. Media đã lưu bị mất/sai kích thước được tải lại khi vòng quét tới job đó. SHA-256 được lưu để hỗ trợ kiểm tra; vòng nền không hash lại toàn bộ tệp mỗi lượt.
- Hàng đợi live tối đa 512 sự kiện; tràn hàng đợi/lỗi ghi được đếm, history catch-up khôi phục tin mới còn truy cập được. Sự kiện xoá/chỉnh sửa đã mất có thể không phục hồi được. Xoá không có chat ID chỉ tăng chỉ số, không đoán nhóm từ message ID.
- Tải dở dùng `.part`, không được đánh dấu saved; lần thử lại ghi lại từ đầu. Checkpoint chỉ tiến sau khi trang tin đã ghi thành công. Không thay corrupt checkpoint bằng trạng thái rỗng; kiểm tra nguyên nhân và phục hồi từ bản sao lưu.
- Thiếu dung lượng dừng công việc, không tự xoá dữ liệu. Nếu không ghi được status, cảnh báo mã lỗi ra stderr. Phiên Telegram bị thu hồi dừng archive và cần xác thực lại qua luồng có sẵn.
- Khoá ghi dùng tạo file độc quyền, dùng được trên workspace chia sẻ host/container. Sau crash khoá có thể còn. Chỉ sau khi kiểm tra không còn writer trên **mọi** process/container, người vận hành mới gỡ khoá stale rồi chạy lại; không tự đoán theo PID.
- Không có retention tự xoá. Backup SQLite cũ **không bao gồm đầy đủ** kho JSON/media này: cần sao lưu riêng thư mục archive và dung lượng lưu trữ phù hợp. Quyền hệ điều hành của thư mục vẫn cần do chủ máy quản lý.

## Kích hoạt và nghiệm thu
Sau khi được duyệt deploy/cấu hình, khởi chạy một writer; kiểm tra `status.json`, một nhóm không có bot, một media nhỏ, một lần restart/catch-up và chứng minh nhóm bị tắt không phát sinh thư mục hay request history/download. Không gửi tin thử vào nhóm. Kiểm chứng local dùng fixture không thay thế nghiệm thu Telegram thật.

Rollback: tắt `ACCOUNT_ARCHIVE_ENABLED`, dừng runner headless nếu có và restart tiến trình đã chọn theo quy trình duyệt. Giữ lại các tệp archive; không thay chính sách nhóm của bot.
