# Implementation Plan: Độ trễ đồng bộ lịch sử

## Summary
Đo đường đi từ nguồn lịch sử qua lọc trùng, JSONL, SQLite và FTS. Tách việc tạo vector khỏi thời gian chờ phản hồi. Ghi nhận thời gian theo giai đoạn với số liệu tổng hợp.

## Technical Context
Node 24, SandboxFs, SQLite WAL, TypeScript. Lệnh đồng bộ và công cụ AI cùng đi qua GroupSyncService. Các bản ghi đã lưu dùng chung hàng đợi ghi.

## Constitution Check
Giữ ranh giới nhóm, kiểm tra trước khi ghi, xử lý thông tin nhạy cảm và cơ chế phục hồi từ JSONL. Không đổi quyền, giao thức, cấu hình, schema, định dạng tệp hay lời nhắc.

## Project Structure
Giới hạn mã ứng dụng trong src/storage/group-memory-db.ts và src/storage/group-sync-service.ts. Kiểm thử với thư mục tạm và nguồn lịch sử giả.

## Component Design & Contracts
- Dùng chung bước chuẩn bị bản ghi, kiểm tra opt-out trong hàng đợi. Ghi từng lô cùng tháng qua SandboxFs trước khi mở giao dịch SQLite đồng bộ. Không giữ giao dịch qua thao tác bất đồng bộ.
- Xây chỉ mục toàn văn trước khi báo thành công. Xử lý vector tuần tự sau khi ghi xong, giữ giới hạn hiện có. Lỗi vector không làm hỏng phần tìm kiếm văn bản.
- Giới hạn kích thước lô để tránh chặn lâu các nhóm khác. JSONL và SQLite là hai tài nguyên riêng. Nếu SQLite lỗi, giữ JSONL làm nguồn phục hồi và không tiến con trỏ.

## Verification Plan
Đo bản đã triển khai và bản mới trên cùng dữ liệu tổng hợp. Chạy kiểm thử phạm vi hẹp, typecheck và build. Phân biệt thời gian đo cục bộ với thời gian hỏi đáp thật.
