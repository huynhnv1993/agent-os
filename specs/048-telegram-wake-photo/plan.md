# Kế hoạch xử lý lời gọi Telegram

## Bối cảnh và thiết kế

Bot API chuyển cả tin mới và bản sửa cho quản trị. Bộ nghe nền ghi nhận cả hai nhưng bộ định tuyến chat chỉ nghe tin mới. Đánh dấu tạm thời bằng ID những tin nhóm chưa kích hoạt bot, có giới hạn tuổi và số lượng. Tiêu thụ dấu này trước khi chờ xử lý lời gọi. Sau khởi động lại, bỏ qua bản sửa thiếu tin gốc để tránh phát lại.

Trong luồng đã kiểm tra quyền, phân biệt lời gọi trống, câu hỏi về sự hiện diện của avatar và yêu cầu xem. Dùng bí danh từ cấu hình, nhóm và người gửi. Dùng cùng bộ đối chiếu thành viên, không thêm danh bạ, không gửi ảnh để trả lời câu hỏi chỉ kiểm tra. Không suy diễn khuôn mặt từ ảnh đại diện.

## Kiểm tra nguyên tắc và hợp đồng

Giữ nguyên đường xác thực, hạn mức, kiểm tra quyền gửi, sự đồng ý của chủ ảnh, danh sách từ chối, phạm vi nhóm, chủ đề và kiểm tra gửi trùng. Không thêm bảng, thay API Telegram, thay model hoặc thay cấu hình nhóm. Không lưu nội dung tin nhắn trong bộ nhớ kiểm soát bản sửa.

## Kiểm thử

Chạy kiểm thử router, pipeline Telegram, nhận diện yêu cầu ảnh, bộ phân tích lệnh và hồi quy quản trị. Kiểm tra kiểu, build, kiểm tra ngoại tuyến cùng bản biên dịch, không gửi tin thử ra ngoài.
