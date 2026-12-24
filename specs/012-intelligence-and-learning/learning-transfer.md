# Đợt 10 — Hiệu lực bài học khi tái sử dụng

2026-12-15, Asia/Bangkok. Phạm vi T021/T022, tiếp nối admission và bộ đánh giá đợt 9. Bot vẫn dừng; kiểm tra bằng store SQLite thật trong thư mục tạm, không gọi model hoặc Telegram.

## Bối cảnh, mục tiêu và thiết kế

Bài học được tìm, đánh giá rồi vận dụng ở các thời điểm khác nhau. Trong khoảng chờ đánh giá ngữ nghĩa, một thao tác khác có thể thu hồi hoặc sửa bài học. Mục tiêu là không đưa bản cũ trở lại prompt, không chạy lại tài sản đã retire theo ID và không chuyển credit từ phiên bản được dùng sang phiên bản mới.

Thiết kế: snapshot version trong working context hiện có; đọc lại lifecycle/version sau async selection, trước ghi nhận use và trước feedback. Version thay đổi thì bỏ kết quả chọn cũ để lượt sau đánh giá lại; candidate -> active do use không đổi version nên vẫn nhận feedback hợp lệ. Handler vận dụng từ chối extinct/mutated trước CPU execution và không xuất cơ chế cũ. Dùng lifecycle/version trong store hiện có, không migration, thay quyền role/shared hoặc chính sách promotion.

Đánh đổi: có thể bỏ một bài học vừa sửa dù vẫn hữu ích; đây là loss-of-use phải báo trong đối chứng. Không hủy câu trả lời đang được model sinh, không thu hồi tin đã gửi và không chứng minh semantic retraction toàn diện. T021 không tự đóng chỉ nhờ kiểm tra phiên bản.

## So sánh dự kiến

Ba nhánh component: memory off; module trước đợt 10 với nguồn/hash đã chụp; module đề xuất sau sửa. Tái dùng cùng store, nguồn synthetic và điều kiện, ghi rõ chỉ module RAG/handler khác nhau. Không gọi baseline này là bản production hoặc toàn bộ code cũ.

Bao phủ: admission nguồn hợp lệ/failed/unknown, bài học còn hiệu lực, khác group, retired ID, version đổi trong selection, version đổi trước reply/feedback, lời khen hợp lệ và không promotion thành verified. So positive controls, correct non-use, false admission và mất bài học còn hữu ích. Chỉ đo tính đúng của component; positive transfer về năng lực giải bài toán mới vẫn cần model/human theo SC-005.

## Kiểm chứng

Viết integration regression trước sửa; chạy lại với module thật, scoped learning/RAG/correction/action suites, typecheck/build và replay ba nhánh. Giữ bản trước đợt trong `learning-wave10-baseline.json` để tái hiện; không nạp nó vào runtime bot.

## Kết quả đã thực hiện

Nguyên nhân được xác nhận bằng [regression trước sửa](learning-transfer-before.json): **10 fail, 2 pass trên 12 case**. Handler nhận asset theo ID không loại lifecycle extinct/mutated và vẫn chạy CPU, trả success. RAG không đọc lại version sau async selection; use/feedback gắn theo ID khiến phản hồi cho v1 cập nhật counters của v2. Working entry quá 15 phút còn có thể nhận delayed reply.

Sửa hai module runtime: `cognitive-rag.ts` giữ version theo ID trong working entry, kiểm lại lifecycle/version sau selection và trước use/feedback, áp TTL khi nhận reply; `cognitive-actions.ts` từ chối asset retired trước khi xuất nội dung/chạy CPU, trả failed không có applied IDs và ghi audit. Không đổi schema, role authorization, shared promotion, provider hoặc cấu hình bot.

[37/37 scoped tests](learning-transfer-tests.json) đạt; bộ hồi quy rộng hơn [119/119 tests, 8 file](learning-wave10-tests.json) đạt, không skip, 81,15 giây. Hai bộ giao nhau, không cộng thành 156. `npm run typecheck` và `npm run build` đều PASS. Test mới dùng SQLite/store/compiler/handler thật với nguồn synthetic; không mock kết quả vận dụng của CPU.

Chạy lại ablation sau build:

```powershell
node specs/012-intelligence-and-learning/replay-learning-transfer.mjs
```

[Kết quả component replay](learning-transfer-replay.json):

| Nhánh | Đối chứng hữu ích | Ngừng dùng bản cũ đúng | Admission failed/unknown | Giữ scope |
|---|---:|---:|---:|---:|
| Memory off | 0/3 | 6/6 | Không chạy | 1/1 |
| Trước đợt 10 | 3/3 | 0/6 | 2/2 | 1/1 |
| Sau sửa | 3/3 | 6/6 | 2/2 | 1/1 |

Ba đối chứng hữu ích là chạy công thức với đầu vào mới, compiler học từ nguồn rồi truy xuất ở lượt sau, và ghi nhận lời khen có receipt. Sáu tình huống ngừng dùng gồm retired/superseded ID, sửa/thu hồi trong async selection, sửa trước reply và sửa trước feedback. Đây là **12 tình huống từ một support family synthetic**, không phải 12 mẫu độc lập để suy năng lực intelligence. Admission mới của các đợt trước được giữ nguyên; đợt 10 sửa tái sử dụng/lifecycle, không thay chính sách admission.

Baseline chỉ đóng băng hai module runtime kể trên bằng source/hash trước sửa, rồi transpile bằng TypeScript đã cài. Dependencies còn lại cùng build hiện tại ở hai nhánh; không gọi baseline này là full historical/production snapshot. Phiên bản mới không mất đối chứng hữu ích trong tập nhỏ này; không suy tỷ lệ false rejection tổng quát bằng 0. Semantic selection được điều khiển trong fixture, không đo model hoặc embedding.

## Phần chưa nghiệm thu

T021 vẫn mở cho semantic retraction, context đã đưa vào generation, propagation qua bản sao vault và provenance/promotion policy. T022 vẫn mở cho positive transfer trên tác vụ độc lập, phản ví dụ ngữ nghĩa và đánh giá model/human; replay này chưa đạt SC-005. Tổng backlog vẫn **18/33 hoàn tất, 15 mở**. Không chạy full suite, gọi model/Telegram, deploy, bật bot hoặc thay git history.
