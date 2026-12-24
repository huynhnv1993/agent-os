# Quy trình từ kho tin đến câu trả lời

**Thư mục** `specs/047-workflow-evidence` · 18/12/2026

## Tình huống và kiểm thử

- P1. Khi bot bỏ sót tin, chủ nhóm gõ câu hỏi ngay khi vào Quy trình. Một lần tìm cho biết đã đọc kho nào, có bao nhiêu kết quả và trích đoạn nào vừa giới hạn. Không lưu câu hỏi, thay đổi cấu hình, gọi AI hoặc gửi Telegram.
- P1. Phân biệt tin chưa thu thập, chỉ mục thiếu hoặc có thể cũ, từ khóa chưa khớp, lỗi đọc và chính sách trả lời. Đi được đến tin nhắn, mẫu xử lý dữ liệu, mẫu trả lời và chat riêng theo đúng nhóm.
- P1. Nhìn thấy phiên bản đang áp dụng, nguồn tài khoản và phạm vi. Thử một bản nháp hiển thị kết quả tìm thực tế của chính bản đó. Giữ riêng minh họa, mô phỏng, kiểm tra bằng AI và hành động với nhóm.
- P2. Trên màn hình nhỏ hoặc khi dùng bàn phím, người dùng có thể tìm, chọn mẫu, sửa tham số, thử lại và xem lịch sử. Đổi nhóm, phản hồi muộn và xung đột phiên bản không trộn dữ liệu.

## Làm rõ phạm vi

Sửa màn quản trị, giữ nguyên cách Telegram nhận tin, phân loại ý định, tìm kiếm, gửi tin, đồng bộ và tính quyền. Chỉ mục tài khoản và kho bot là hai nguồn khác nhau. Kết quả tìm từ khóa không dự đoán đầy đủ câu trả lời Telegram. Không tự kích hoạt mẫu. Không lưu thêm nội dung tin vào lịch sử quy trình.

## Yêu cầu

- FR01. Ba điểm vào theo nghiệp vụ gồm Kho tin, Tìm nguồn và Bot trả lời. Hiển thị trực tiếp việc cần làm cho từng điểm, các tùy chọn ít dùng mở theo nhu cầu.
- FR02. Kiểm tra nguồn dùng cùng bộ truy hồi và cách cắt trích đoạn của quy trình. Hiển thị trạng thái từng nguồn đã chọn, phân biệt số mục, trích đoạn, ngưỡng và giới hạn quét. Không tự mở rộng phạm vi.
- FR03. Mô phỏng theo bước thực thi, kể cả khi sửa ngưỡng hoặc nối lại đường đi. Khi đổi câu hỏi phải nhận biết được kết quả cũ. Kết quả chi tiết chỉ tồn tại trong lượt xem hiện tại.
- FR04. Giữ đủ năm mẫu, trình sửa từng bước, hủy, đối chiếu, khôi phục, xác nhận thay bản và điều kiện mô phỏng đúng phiên bản của Spec 046.
- NFR01. Không phụ thuộc gói mới. Kiểm tra quyền nhóm và nguồn, bảo vệ nội dung, giới hạn đầu vào và loại dữ liệu gửi ra theo cơ chế hiện hành. Không đưa truy vấn vào URL, nhật ký hoặc bộ nhớ trình duyệt lâu dài.

## Tiêu chí hoàn tất

- SC01. Thử truy vấn cần một thao tác sau khi nhập. Không cần tạo bản nháp hoặc chờ AI. Xem được kết quả và phần bị giới hạn mà không chuyển màn.
- SC02. Kiểm thử hai tài khoản cùng nhóm, kho bot, nhóm khác, trống, lỗi, giới hạn ký tự, phiên bản và hủy. So sánh kết quả với bộ truy hồi, kiểm tra lịch sử không chứa trích đoạn mô phỏng.
- SC03. Xác minh Chromium 375, 768, 1440 px, sáng và tối, thao tác bàn phím, không tràn ngang và không lỗi JavaScript. Chạy build, kiểm tra kiểu và bộ kiểm thử liên quan.
