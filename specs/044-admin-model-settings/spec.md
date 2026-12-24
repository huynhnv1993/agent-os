# Feature Specification — Chọn model trong trang quản trị

**Feature Directory** `specs/044-admin-model-settings`\
**Status** Deployed on 2026-12-17. Provider switching verified with synthetic providers.

## User Scenarios & Testing
- P1. Chủ máy xem cấu hình đang chạy, đổi model, chọn Gemini API của Google, proxy theo giao thức Gemini hoặc dịch vụ tương thích OpenAI. Thử bằng một yêu cầu văn bản độc lập. Lỗi giữ nguyên tuyến hiện hành.
- P1. Áp dụng cho lượt mới trong mọi nhóm, chat quản trị và tác vụ suy luận. Đọc lại sau khởi động. Trở về cấu hình khởi động và các ưu tiên nhóm bất cứ lúc nào.
- P2. Điện thoại và máy tính đều hiển thị đích nhận dữ liệu. Đổi nhà cung cấp hoặc URL không được tự gửi khóa cũ sang đích khác.
- P2. Chủ máy có thể tải danh sách model từ dịch vụ đã chọn sau khi điền thông tin kết nối, kể cả khi chưa nhập mã. Nếu dịch vụ không liệt kê model, vẫn nhập tay và thử được.

## Requirements
- FR-1. Chủ máy nhập mã model theo nhà cung cấp. Không chọn theo tên nhóm, câu hỏi mẫu hoặc danh sách model cố định.
- FR-2. Giữ phân vai, bằng chứng, ảnh đầu vào và ranh giới quyền công cụ. Chat quản trị chỉ đọc. Không thay bộ tạo ảnh, embedding hoặc tài khoản Telegram.
- FR-3. Chỉ tải danh sách khi chủ máy yêu cầu. Giới hạn số mã được trả về, bỏ trùng và loại bỏ các model Gemini chỉ dành cho tác vụ khác khi API cung cấp thông tin này. Danh sách không thay đổi cấu hình.
- FR-4. Lệnh xem trạng thái của chủ máy sử dụng provider và model đang hoạt động. Không gửi URL hay khóa cho người trong nhóm.
- NFR-1. Chỉ phiên quản trị cùng nguồn, dữ liệu đầu vào kiểm tra chặt, chỉ trả các trường công khai. Chống lưu đè từ tab cũ. Ghi nhật ký thao tác đã lược dữ liệu nhạy cảm.
- NFR-2. Chỉ nhận khóa qua thân POST. Bảo vệ khóa trên đĩa. Không ghi khóa vào URL, thông báo, nhật ký, tệp môi trường hay bộ nhớ trình duyệt.

## Success Criteria
Tests cover switching, isolation, persistence, reset, bad inputs, concurrent changes, secret handling, protocol failures and regression boundaries. Verify the actual UI in a browser using an isolated workspace and synthetic providers.
