# Quyết định cần chốt trước phần nâng cấp lưu trữ và provider

Ngày 15/12/2026. Người dùng đã duyệt D1/D2/D3 bằng “đồng ý”. Triển khai theo [đợt 14](code-wave14.md); migration/backfill production, deploy và human blind review vẫn là các gate riêng. [Đợt 13](code-wave13.md) giữ nguyên làm bằng chứng lịch sử.

## D1 — Provider policy, T007

Constitution hiện yêu cầu chỉ official local CLI; source hiện có CLI/API/bridge. Đề xuất cập nhật nguyên tắc inference thành: **cho phép official CLI và API/bridge do chủ dự án cấu hình tường minh với cơ chế xác thực hợp lệ; không scrape, bypass hoặc lấy token IDE không được công bố; model không được tự chọn endpoint hoặc cấp quyền thao tác**. Executor, audit, sandbox và publishing/consent gates giữ nguyên. Bridge không được xem là đã duyệt chỉ vì hiện có code; cần kiểm nguồn credentials của adapter trước release.

Phương án còn lại là giữ CLI-only và loại API/bridge khỏi đường phát hành. Việc này ảnh hưởng lựa chọn vận hành nên không tự chọn thay người dùng. Chưa đề xuất đổi provider/model, key hoặc cài package.

## D2 — Metadata và provenance, T021/T024/T025

Đề xuất duyệt thay persistence theo hợp đồng dưới đây, ưu tiên additive và tương thích dữ liệu cũ. Bước đầu chỉ triển khai code và fixture cục bộ; migration/backfill production là bước duyệt riêng.

| Dữ liệu | Hợp đồng đề xuất | Missing / migration |
|---|---|---|
| Transcript | Thêm optional `messageId`, `topicId`, `replyToMessageId`, `artifactRefs`, `origin` vào record JSONL hiện có. Identity theo chat + message; topic là ranh giới đọc, không phải identity thay thế. `replyToMessageId` khác `replyToUserId` | Giữ reader tương thích `tgMsgId` legacy; không suy topic/reply từ text hoặc thứ tự dòng; không rewrite transcript cũ |
| Ingestion | Cùng contract qua Bot API observer, MTProto live, sync và observe-only; timestamp từ nguồn khi có. Artifact refs chỉ do server tạo, gắn chat/message, không nhận path tùy ý từ model | Metadata không có ở nguồn để unknown; đọc reply chain phải kiểm scope/opt-out/correction và byte/depth cap |
| Vault provenance | Thêm bảng provenance versioned trong vault: vault asset ID/version → source chat/asset ID/version; dữ liệu server-only, không đưa source chat vào prompt nhóm khác. Ghi đủ parent links trước khi asset eligible | Bản sao legacy thiếu provenance giữ unknown và cần owner review; không tự suy origin từ UUID/title. Không tự quét/sửa các kho production |
| Invalidation | So version/lifecycle nguồn trước selection/use/promotion; group correction làm bản sao/derived asset liên quan không eligible cho đến review | Không xóa history; thiếu source hoặc lineage cycle thì chặn sử dụng derived asset và báo lý do nội bộ |
| Task/receipt | Durable task ID gắn chat/topic/actor/request version; receipt ghi operation, artifact lineage, message IDs, outcome và attempt ID. Unique operation key cho dedupe | Restart đọc trạng thái; pending/unknown không gửi lại tự động, đặc biệt timeout sau send. Delivery không tự có nghĩa task hoàn tất |
| Sync coverage | Cursor riêng từng filter; ghi scanned range, exhausted/partial, missing-file repair và lý do dừng | Cursor chỉ commit sau ghi dữ liệu tương ứng; không suy coverage complete từ count hoặc cursor hiện có |

Yêu cầu implementation sau duyệt: migration có version, transaction theo từng DB, chạy lại idempotent; fixture database cũ mở được, interrupted migration rollback được. Với lineage xuyên nhiều SQLite, không tuyên bố distributed transaction: đánh dấu bản sao pending cho đến khi provenance đầy đủ; reader fail closed. Không thay quyền đọc nhóm hoặc tự publish tri thức global.

Rollback: giữ các trường/bảng additive và tắt đường mới; không xóa cột/bảng hoặc phục hồi bản cũ làm mất guard quyền. Dữ liệu legacy chưa xác minh vẫn không được tự nâng thành validated. Không tự chọn TTL/retention production; dùng TTL hiện có ở runtime và để quyết định retention riêng trước deploy.

## D3 — Đánh giá model và người dùng, T018/T022/T030–T032

Giữ corpus reserved đóng; chỉ dùng development để sửa code. Sau review độc lập nguồn/family, chạy model đã cấu hình trên input synthetic, cùng snapshot/tools/budget, ghi failure và cost unavailable nếu provider không cung cấp. Chưa có cơ sở nâng model hoặc fine-tune. Không dùng các test fixture trong đợt 13 để kết luận độ sâu tư duy hay chuyển giao kiến thức.

Đề xuất batch đầu: 12 development family, baseline/current, tối đa 24 lượt model và tổng 10 phút, không tool có side effect, không gửi Telegram; không dùng đầu ra cho self-learning. Đây chỉ là smoke comparison, chưa đủ gate 120 family/40 held-out. Human blind review vẫn cần người thật; không thay bằng đánh giá của chính model.

## Căn cứ yêu cầu duyệt

AGENTS.md người dùng cung cấp, mục Safety And Permissions: **“Ask first: … Change … DB schema, auth, secrets, or production config.”** [Plan hiện hành](plan.md) bổ sung gate với persistence shape/migration và provider policy. Chỉ thị tiếp tục đã cho phép sửa code logic và kiểm thử cục bộ; tài liệu này làm cụ thể các lựa chọn persistence/provider trước khi thực hiện phần cần quyết định.
