# 🎨 UI/UX DESIGN SYSTEM & GUARDRAILS (ANTI-AI SLOP)

Tài liệu này xác định các nguyên tắc thiết kế giao diện, hệ thống token và quy chuẩn chống "AI slop" áp dụng cho dự án và môi trường làm việc của Agent.

---

## 🚫 1. Anti-AI Slop Guardrails (Bộ quy tắc cấm kỵ)

Để tránh tạo ra các giao diện generic, rập khuôn, thiếu hồn và mang tính "AI template":

### 1.1 Màu sắc & Chủ đề (Colors & Themes)
- ❌ **CẤM dark theme mặc định kiểu generic**: Không tự ý biến giao diện thành nền tối than chì/tím đen với hiệu ứng neon mờ ảo trừ khi sản phẩm có yêu cầu đặc thù rõ ràng.
- ❌ **CẤM gradient tím/hồng AI cliché**: Tuyệt đối tránh các dải màu gradient tím - hồng - xanh cyan mờ sương (AI haze, magenta glow).
- ❌ **CẤM hiệu ứng trang trí thừa thãi**: Không dùng bóng đổ phóng đại mờ nhạt (diffuse colorful glow), quầng sáng tỏa tròn vô nghĩa (radial halos/spotlights), hoặc lưới chấm mờ (grid overlay) trừ khi đó là một yếu tố biểu tượng có chủ đích.
- ✅ **ƯU TIÊN**: Nền sáng sạch (light/clean surface), độ tương phản cao đạt chuẩn WCAG AA/AAA, phân cấp thị giác rõ ràng bằng độ đậm (weight) và tỷ lệ (scale) thay vì dựa vào màu sắc lòe loẹt.

### 1.2 Bố cục & Phân cấp (Layout & Hierarchy)
- ❌ **CẤM cấu trúc "hộp trong hộp" (nested cards)**: Tránh việc bọc thẻ bên trong thẻ nhiều tầng gây ngột ngạt và lãng phí không gian.
- ❌ **CẤM khoảng cách đơn điệu (monotonous spacing)**: Tránh dùng cùng một mức padding/margin (ví dụ 16px) cho mọi thành phần khiến giao diện mất nhịp điệu (rhythm).
- ✅ **ƯU TIÊN**: Sử dụng khoảng trắng thở (intentional white space), nhóm các phần tử liên quan (Gestalt proximity), phân tách khu vực bằng subtle borders hoặc nền nhẹ thay vì shadow nặng nề.

### 1.3 Typography & Nội dung (Typography & Microcopy)
- ❌ **CẤM flat type hierarchy**: Tránh việc tiêu đề và nội dung có kích thước và độ tương phản quá tương đồng.
- ❌ **CẤM AI copy sáo rỗng**: Không dùng từ ngữ mang tính trình diễn ("Delve into", "Seamlessly unleash", "Next-gen synergy", câu châm ngôn vô thưởng vô phạt).
- ✅ **ƯU TIÊN**: Typography có cá tính, tỷ lệ rõ ràng (Hero / H1 / H2 / Body / Caption), line-height cân đối (1.4 - 1.6 cho body text, 1.1 - 1.25 cho headings).

### 1.4 Chuyển động & Tương tác (Motion & Micro-interactions)
- ❌ **CẤM hiệu ứng rung nảy (bounce easing) rẻ tiền**: Tránh các chuyển động nảy quá đà, con trỏ nhấp nháy giả tạo hoặc marquee chuyển động liên tục gây xao nhãng.
- ✅ **ƯU TIÊN**: Chuyển động chức năng, thời gian chuyển cảnh nhanh và dứt khoát (150ms - 250ms), easing tự nhiên (cubic-bezier / ease-out).

---

## 📐 2. Hệ Thống Token Chuẩn (Core Foundations)

### 2.1 Bảng màu (Color Palette)
- **Nền chính (Background)**: `#FFFFFF` (Light), `#F8F9FA` (Subtle tint), `#F1F3F5` (Muted surface).
- **Văn bản (Text)**: 
  - Primary text: `#111827` (Gray-900 - Độ tương phản tối đa).
  - Secondary text: `#4B5563` (Gray-600 - Thông tin bổ trợ).
  - Muted text: `#9CA3AF` (Gray-400 - Placeholder / Hint).
- **Đường viền (Borders)**: `#E5E7EB` (Gray-200), `#D1D5DB` (Gray-300 cho interactive elements).
- **Màu nhấn (Brand/Accent)**: Chọn 1 màu nhấn chủ đạo có sắc thái rõ ràng, áp dụng có tiết chế cho các nút Primary và trạng thái Active.
- **Màu chức năng (Status)**:
  - Success: `#059669` (Emerald)
  - Warning: `#D97706` (Amber)
  - Error: `#DC2626` (Red)
  - Info: `#2563EB` (Blue)

### 2.2 Quy tắc 4 Trạng thái Bắt buộc (Mandatory 4-State Components)
Mọi component hoặc màn hình tương tác dữ liệu đều phải thiết kế đủ 4 trạng thái:
1. **Default / Success**: Hiển thị dữ liệu trọn vẹn, căn chỉnh chuẩn xác.
2. **Loading State**: Sử dụng skeleton loaders đúng hình dạng layout thực tế; tránh dùng spinner đơn độc giữa màn hình trống.
3. **Empty State**: Minh họa tối giản hoặc icon rõ ràng, kèm lời giải thích ngắn gọn và nút hành động kêu gọi cụ thể (Call-to-Action).
4. **Error State**: Thông báo lỗi lịch sự, rõ ràng nguyên nhân và có nút thử lại (Retry) hoặc giải pháp khắc phục.

---

## 🔍 3. Quy Trình Self-Review Bắt Buộc Trước Khi Báo Hoàn Thành

Trước khi thông báo hoàn thành bất kỳ task UI nào, Agent và Developer phải thực hiện tự rà soát:

1. **Kiểm tra độ phản hồi (Responsive Verification)**:
   - Mobile: 375px - 390px (iPhone/Android tiêu chuẩn).
   - Tablet: 768px (iPad/Portrait).
   - Desktop: 1280px - 1440px.
   - Không bị tràn viền ngang (horizontal scroll), không vỡ chữ, touch target tối thiểu 44x44px.

2. **Chạy Impeccable Detector**:
   - Sử dụng lệnh: `npx impeccable detect <thư mục hoặc file UI>`
   - Quét qua 62 quy tắc bắt lỗi trực tiếp để triệt tiêu các anti-patterns thiết kế.

3. **Thẩm định chất lượng (Visual & Craft Heuristics)**:
   - Dùng `/impeccable critique` hoặc `/impeccable audit` để đánh giá thang điểm P0–P3.
   - Dùng `/impeccable polish` cho lượt tinh chỉnh hoàn thiện cuối cùng.
   - Sử dụng `webapp-testing` để render và kiểm tra trực quan giao diện thực tế nếu môi trường có test runner/browser.
