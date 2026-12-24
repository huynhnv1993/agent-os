# Kế hoạch kiểm soát phản hồi Telegram

## Summary
Tách lỗi giải mã lệnh, lỗi dịch vụ và lỗi nội dung ảnh. Ưu tiên ngăn lộ lệnh và gửi sai. Khi không đủ thông tin thì hỏi lại hoặc báo chưa gửi.

## Technical Context
TypeScript, Zod, grammY, bộ thực thi công cụ, bộ nhớ hội thoại và luồng đọc ảnh đang có. Dùng lại mô hình đã cấu hình, chỉ kiểm tra khi có ảnh mới.

## Constitution Check
Giữ phân quyền, nguồn tệp trong sandbox, kiểm tra quyền đăng, mô hình chỉ đọc, nhật ký thao tác. Dùng lại dữ liệu tương tác của chính thành viên theo nhóm, không ghi luật hay thêm bảng.

## Project Structure
Kiểm tra dữ liệu trả về tại ranh giới mô hình. Đưa ngữ cảnh vẽ vào luồng truy vấn và đối chiếu tệp trước khi đăng. Lọc tag tại ranh giới gửi Telegram.

## Component Design & Contracts
- Chấp nhận mô tả phù hợp giới hạn dịch vụ ảnh. Từ chối cả lô lệnh sai. Lời đáp và chú thích có lẫn cấu trúc nội bộ phải an toàn trước khi lưu và gửi.
- Tin trả lời cụ thể có ưu tiên cao nhất khi làm lại. Đối chiếu ảnh thật với yêu cầu người dùng, không chỉ với câu do mô hình viết. Giới hạn thời gian và không cho bộ kiểm tra gọi công cụ. Khi bị chặn, không cập nhật ảnh đã gửi.
- Đọc lời dặn theo người gửi và nhóm, phân biệt từ chối, cho phép lại và trích dẫn. Kiểm tra cả tin đang hỏi và câu sắp gửi. Không tự áp dụng cho thành viên khác.

## Verification Plan
Tái hiện trong container cũ bằng bản ghi cục bộ chỉ đọc. Dùng hình tổng hợp, mô hình giả lập, Telegram giả lập và phép thử đọc ảnh tổng hợp trên cấu hình hiện tại nếu khả dụng. Kiểm tra dịch vụ cũ và mới bằng mã băm, trạng thái và bản ghi tổng hợp.
