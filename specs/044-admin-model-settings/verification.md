# Kiểm chứng cấu hình model

Đường dẫn cập nhật là `/#config` trong console chạy cùng bot. Chỉ kiểm tra bằng dịch vụ giả lập, không thay đổi khóa thật hoặc nhắn tin cho nhóm.

## Kết quả tại máy

- `npm run typecheck`, `npm run build` và các kiểm thử về cấu hình, Gemini, OpenAI, quyền và console đều đạt.
- Kiểm thử lệnh `/status` trong hội thoại giả lập xác nhận model thực tế trước khi đổi, sau khi áp dụng và sau khi khôi phục. Kiểm thử dịch vụ xác nhận giữ nguyên tuyến của lượt đang chạy, cách ly khóa theo đích và khôi phục cấu hình khi khởi động lại.
- Chạy `node specs/044-admin-model-settings/check-ui.mjs` với Playwright có sẵn, sau khi build. Chromium kiểm tra chiều rộng 320, 390, 768, 1024 và 1440 px, giao diện sáng và tối. Không phát hiện tràn ngang hoặc lỗi JavaScript.
- Kiểm tra tải danh sách theo yêu cầu, nhập tay khi proxy không liệt kê model, kiểm tra kết nối trước khi áp dụng, làm mới, từ chối thay đổi từ tab cũ và khôi phục mặc định. Dữ liệu kiểm thử không xuất hiện trong URL, nhật ký thao tác hoặc bộ nhớ trình duyệt.

## Triển khai ngày 17/12/2026

Đã triển khai cùng [bản sửa tóm tắt lịch sử](../045-telegram-history-recap/verification.md). Trang gốc và các tệp JS, CSS của màn cấu hình trả HTTP 200, nội dung trùng với bản đã kiểm thử. API cấu hình trả HTTP 401 khi chưa đăng nhập. Giữ nguyên cấu hình đang dùng. Đã kiểm tra tạo bản tóm tắt với provider đang hoạt động, chưa đổi sang Gemini bằng khóa thật hoặc thay đổi thiết lập của chủ máy.
