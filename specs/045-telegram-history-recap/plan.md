# Implementation Plan

## Summary
Phân biệt tổng hợp theo số tin với tìm kiếm theo độ liên quan. Tái sử dụng đánh giá ngữ nghĩa mỗi lượt, không thêm lần gọi mặc định.

## Technical Context
Telegram có thể gán message_thread_id cho một tin trả lời bình thường. Chỉ giới hạn theo chủ đề diễn đàn đã xác định. Không dùng mốc từ mô hình hoặc đồng nhất thứ tự ghi tệp với thứ tự gửi tin.

## Constitution Check
Đọc trong nhóm được phép, không thay đổi quyền hay schema, không truyền thông tin xác thực, không cấp công cụ cho lần tổng hợp. Chặn lệnh sai tại bộ phân tích và khi xuất bản.

## Project Structure
Mở rộng đánh giá lượt và bộ đọc transcript. Tách logic mốc đọc, chuẩn bị nguồn và trình bày độ phủ khỏi luồng Telegram chung.

## Component Design & Contracts
Kiểm tra tham chiếu và số lượng với dữ liệu đầu vào. Lọc trùng, bảo vệ opt-out và hiệu chỉnh trước khi gửi văn bản cho mô hình. Bỏ nguyên tin vượt ngân sách, không cắt mất điều kiện. Dùng xác nhận giao tin và nhật ký có sẵn.

## Verification Plan
So sánh bộ phân tích đang chạy và bản mới với cùng dữ liệu lỗi. Kiểm thử từng lớp và đường đi đầu cuối bằng dữ liệu giả lập. Không thay container đang chạy.
