# Gửi ảnh và phản hồi trong nhóm Telegram

**Feature Directory** `specs/043-telegram-image-delivery`

## User Scenarios & Testing
- P1. Khi nhờ vẽ lại trong một tin trả lời, giữ cảnh chính, hành động, cảm xúc và các điều chỉnh của người hỏi. Có thể sửa một chi tiết mà không biến chi tiết đó thành toàn bộ bức ảnh.
- P1. Lệnh vẽ hợp lệ với mô tả 735 ký tự đi tới bộ thực thi. Dữ liệu điều khiển sai, thiếu, lồng nhau hoặc lẫn trong lời đáp không được chuyển thành tin nhắn hay được thi hành từng phần. Vẫn trả lời văn bản và JSON thông thường.
- P1. Giữ lại ảnh lệch cảnh hoặc không kiểm tra được. Chỉ ghi nhận đã gửi sau khi nhận phản hồi Telegram. Báo ngắn gọn khi dịch vụ ảnh lỗi.
- P1. Khi thành viên tự yêu cầu ngừng tag, tôn trọng phạm vi chủ đề hay toàn nhóm của lời dặn, kể cả khi người khác yêu cầu và trong chú thích ảnh.

## Requirements
- Giữ nguyên kiểm tra nhóm, vai trò, đồng ý của chủ thể, cách ly dữ liệu và giới hạn truy cập tệp. Lịch sử dùng để đối chiếu, không tự cấp quyền thực thi.
- Không cố định tên, nhóm, chủ đề hay nội dung ảnh. Không thay đổi cơ sở dữ liệu, thông tin đăng nhập hay dịch vụ đã cấu hình.
- Không đưa JSON nội bộ, đường dẫn ảnh tạo hoặc chi tiết lỗi kỹ thuật vào câu trả lời của lượt vẽ. Không thử lại yêu cầu gửi có kết quả chưa chắc chắn.

## Success Criteria
- Đối chiếu bản ghi lỗi trước và sau, kiểm thử các nhánh thành công, lỗi, thiếu tham chiếu, đổi nhóm, dừng công việc và phủ định.
- Typecheck, build, kiểm thử liên quan và kiểm tra container. Không đăng tin thử hay gửi dữ liệu hội thoại thật để kiểm thử.
