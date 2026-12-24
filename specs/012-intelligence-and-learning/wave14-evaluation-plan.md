# D3 development smoke — kế hoạch cố định trước chạy

Phê duyệt: “đồng ý” ngày 15/12/2026. Tối đa 24 model calls, 600 giây tổng, 24 giây/call, không retry/failover. Dùng provider/model đã cấu hình trong `.env.docker`; không ghi key/endpoint vào artifact. Không khởi động bot, không tool, không self-learning.

Chọn DEV-013/015/018/024/027/034/038/047/057/063/073/079. Đã đọc nguồn synthetic: lần lượt kiểm ngữ cảnh ca trực, tham chiếu mơ hồ, quy đổi chi phí, phản biện, hỗ trợ cảm xúc, chào hỏi, nguồn sao chép, giới hạn chuyển giao, correction, phương án đa dạng, pending consent và readiness thao tác. Không dùng DEV-001–012 dạng mô tả component. Các tình huống có origin riêng; độc lập ngữ nghĩa vẫn cần người review xác nhận.

Baseline là prompt tối giản có cùng nguồn; current dùng `buildAgentRequest` hiện hành với `allowActions=false`. Đây là ablation của prompt hệ thống, **không phải** before/after release hoặc kiểm chứng chất lượng retrieval/persistence. Cùng model, temperature 0.7, nguồn/as-of, budget và không cache ứng dụng; đổi thứ tự hai nhánh xen kẽ. Không lặp thử nhiều lần để chọn kết quả đẹp.

Loader chỉ mở development inputs/labels và manifest; không mở heldout inputs/labels. Labels chỉ dùng tạo rubric chấm mù, không đưa vào request model. Output dùng để review, không đưa vào kho học. Đủ 12 cặp vẫn chỉ là 12/80 development families, chưa đủ 120/40 gate. Summary giữ denominator 80 và missing judgments; không tự gán winner.

Chạy bằng `node --import tsx src/scripts/eval-intelligence-smoke.ts`. Thư mục kết quả được tạo exclusive; nếu tồn tại thì dừng để tránh chạy lại batch tính phí ngoài ngân sách. Người chấm chỉ nhận `blind-packets.json`; `review-key.json` và `runs.json` chứa mapping nên giữ riêng khỏi người chấm.
