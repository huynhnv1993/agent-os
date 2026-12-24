# Gọi bot và hỏi ảnh thành viên trong nhóm

## Tình huống và tiêu chí chấp nhận

- P1. Trong nhóm chỉ trả lời khi được gọi, người gửi sửa một tin vừa gửi để gọi bot. Nhận tối đa một lượt trả lời dù Telegram gửi nhiều bản sửa. Một tin đã gọi bot, lệnh, tin chuyển tiếp hoặc tin cũ không được thực hiện lại.
- P1. Người gửi chỉ gọi bot trong khi trả lời tin của người khác. Bot xác nhận có mặt. Không xem câu trích dẫn là lệnh của người gọi.
- P1. Tên gọi bot ở đầu hoặc cuối lời xin ảnh phải tách khỏi tên người. Đối chiếu thành viên duy nhất trong nhóm, kiểm tra lại với Telegram. Khi hỏi có ảnh hay không, trả lời bằng chữ về avatar bot xem được. Khi xin xem, dùng đường gửi ảnh hiện có.

## Làm rõ phạm vi và giới hạn

Không tự động xử lý lại tin trong kho. Chỉ nhận bản sửa gần đây của tin do chính tiến trình này thấy trước khi có lời gọi. Khi không thể phân biệt tên người với tên gọi bot, ưu tiên hỏi lại. Giữ cách xử lý yêu cầu tìm ảnh cũ, chỉnh sửa, thông tin sinh trắc, từ chối tham gia, quyền, tắt tiếng và biên nhận.

## Kiểm chứng

Dùng tên, bí danh và nhóm giả lập, thử cả câu có dấu, tên ghép, @username, nhiều ứng viên, bản sửa lặp, song song, sai người gửi, lỗi Telegram, ảnh không xem được và tin trích dẫn. Không phát tin vào nhóm thật khi kiểm thử.
