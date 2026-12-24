# Implementation Plan: Quy trình theo mục tiêu

## Summary
Đặt thông tin vận hành và thư viện mẫu trước trình sửa. Giữ thao tác thử tách khỏi bật trả lời và chạy dữ liệu. Dùng lại điều kiện và đồ thị hiện có.

## Technical Context
TypeScript, Zod, Node HTTP, HTML/CSS/JS gốc, Vitest. Kho và chỉ mục theo tài khoản. Bản trả lời theo nhóm. Màn quản trị và worker có thể chạy khác phiên bản.

## Constitution Check
Giữ sandbox, xác thực console, quyền nhóm, kiểm soát đầu ra, giới hạn dung lượng và quyền công cụ. Không thêm gói, migration hay lịch chạy. Không gửi tin thật trong QA.

## Project Structure
- `src/workflows` định nghĩa mẫu, điều kiện thử và phiên bản.
- `src/admin` cung cấp mốc dữ liệu và trạng thái, giao diện hướng dẫn và thử.
- `src/ai/turn-assessment.ts` và `src/telegram` giữ đường đi mặc định khi đánh giá thiếu căn cứ.

## Component Design & Contracts
- Đọc trạng thái cả hai loại, chỉ mục và lần quét gần nhất trong cùng phạm vi. Không đếm lại tin. Xem mẫu tạo bản độc lập, không ghi máy chủ. Đọc lịch sử không được ghi đè bản sửa.
- Mỗi mẫu là một định nghĩa hợp lệ dẫn vào cùng trình sửa. Tách minh họa, mô phỏng với kho thật, thử model và thay đổi đang dùng. Chỉ mô phỏng với kho ghi kết quả xét phát hành.
- Giữ điều kiện quyền và giới hạn hiện hành. Chỉ cung cấp mục tiêu của bản đã chọn cho đánh giá ngữ nghĩa khi đủ điều kiện. Câu hỏi, nguồn và mục tiêu không cấp quyền. Nếu thiếu quyết định đáng tin cậy, giữ luồng mặc định.

## Verification Plan
Vitest theo phạm vi, build, typecheck, kiểm tra hợp đồng và luồng bằng fixture, kiểm tra UI desktop/mobile, rà soát diff và ghi giới hạn kiểm chứng. Tách cập nhật dịch vụ khỏi bật quy trình.
