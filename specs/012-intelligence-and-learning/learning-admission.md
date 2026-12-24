# Admission và ranh giới kho tri thức

**Đợt 10:** admission dưới đây giữ nguyên; bổ sung guard về lifecycle/version khi tái sử dụng bài học. [Replay ba nhánh](learning-transfer.md) giữ nguồn hợp lệ học/truy xuất được và failed/unknown không được nhận, đồng thời chặn stale use/credit. Chưa có independent transfer hoặc model-quality result; xem [verification](verification.md).

Ngày 2026-12-15. Contract triển khai T019; dùng các store đang có, không tạo database, migration hoặc thay quyền shared promotion. Xem [verification](verification.md), [tasks](tasks.md) và [evaluation](evaluation.md).

## Phân loại trên store hiện hữu

| Loại memory | Nơi đang dùng | Điều được lưu và điều chưa chứng minh |
|---|---|---|
| Working | `GroupThreadTracker`, chat history trong RAM, `ImageFocusStore`, `TaskContext` trong generation | Mạch hội thoại, yêu cầu gốc, ràng buộc trong phát biểu, reply/artifact cùng phạm vi. Metadata chat/topic/user/message và TTL giới hạn tiếp nối. Không là sự thật được xác nhận; restart không khôi phục tác vụ đang chạy từ transcript. |
| Episodic | `GroupMemoryDb.recordInteraction`, transcript/trace/metrics | Lời hỏi, đáp và kết quả từng lần thử; failed/partial/unknown vẫn có giá trị chẩn đoán. Ghi lại một câu trả lời không có nghĩa câu trả lời đúng hoặc đủ điều kiện học thành quy tắc. |
| Semantic | Knowledge items, document chunks, hybrid index | Tài liệu/phát biểu với nguồn và trạng thái. Trong đường compileTurn mới, chỉ doc chunks thực sự đưa vào prompt và nội dung đã fetch thành công được chuyển làm chứng cứ. Q&A hoặc summary do model tạo không tự là nguồn thứ cấp độc lập. Các đường ingest khác còn cần audit ở T021/T022. |
| Procedural | `CognitiveAssetStore`, cognitive links | Cách làm, mô hình giải quyết vấn đề, thuật toán ở lifecycle candidate. Nguồn có evidence ID gắn phiên bản nội dung. Admission không phải validation; cần transfer/counterexample trước promotion. |
| Interaction preferences | Member rules/memory, member insights và persona hiện có | Yêu cầu hiện tại phải có ưu tiên hơn sở thích suy đoán. Scope, correction và rút preference thuộc T017/T021; T019 không đổi schema hoặc tự xác nhận tính cách từ hội thoại. |

## Compiler admission

1. Caller cung cấp outcome: generation completed, delivery delivered, validation passed. Thiếu hoặc unknown ở bất kỳ trường nào thì bỏ compile; attempted tool names chỉ là lịch sử thử.
2. Mỗi nguồn phải cùng chat, có sourceRef, content và success. Tool source bắt buộc trỏ exact result index + tool name với trạng thái success. Gọi cùng tool hai lần không làm kết quả lỗi được hưởng trạng thái của lần thành công.
3. Turn hỗn hợp có thể học claim từ nguồn thành công, nhưng không học claim không có nguồn hoặc từ failed/partial/denied/unknown/retracted source. Không đòi có tool nếu đã có tài liệu hợp lệ.
4. Xét tối đa 24 nguồn; mỗi nguồn 40–4.000 ký tự. Đóng gói nguyên đơn vị dưới 3.200 ký tự kể cả metadata. Không cắt mất phủ định/điều kiện ở cuối để ép vừa budget; nguồn không vừa bị bỏ.
5. Synthesis lấy nội dung nguồn đã được admission, không lấy câu trả lời model làm chứng cứ. Nếu utility model không có/lỗi, fallback chỉ dùng một nguồn hoàn chỉnh tối đa 900 ký tự. Không có nguồn phù hợp thì trả `source_requires_supported_synthesis`.
6. Asset mới giữ candidate và boundary "chưa được kiểm chứng độc lập". AutoCompiler không tự enrich/supersede asset đã vượt candidate. Nguồn được liên kết bằng SHA-256 ID theo chat/kind/ref/content; public reference bỏ credentials, query và fragment, local path giữ opaque.

Nguồn đã fetch thành công chỉ chứng minh đã đọc được trang, không chứng minh trang đáng tin hay mọi claim đúng. Utility synthesis vẫn có thể diễn giải sai; kiểm thử hiện tại chứng minh admission và đường đi dữ liệu, chưa chứng minh groundedness của model thật.

## Các đường còn mở

- Passive mining, migration tri thức cũ, profiler và ingest thủ công không nằm toàn bộ trong gate compileTurn mới.
- Owner-private-DM vẫn dùng target vault hiện hữu; quyền global/provenance/transfer phải được chốt ở T007/T021 trước phát hành phần liên quan.
- Correction/retraction cần triệt nguồn cũ ở retrieval, summary/cache và procedure dẫn xuất. Không dùng successful fetch hoặc hai helped để tự promote.
- Human statements có representation trong contract nhưng pipeline không tự coi mọi phát biểu người dùng là nguồn đúng; mở đường này cần attribution và correction tests.
- False rejection có thể tăng khi source vượt budget hoặc thiếu metadata. Giữ positive-control và no-tool-source fixtures; đo loss of useful learning trên corpus độc lập ở T022/T031.
