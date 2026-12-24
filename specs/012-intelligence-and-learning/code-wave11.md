# Đợt 11 — Sửa correctness trước kiểm thử tích hợp

Ngày 15/12/2026. Theo yêu cầu sửa các lỗi code còn có căn cứ rồi kiểm thử sau.

## Bối cảnh và thiết kế

Snapshot đầu đợt: [hash manifest](code-wave11-baseline.json). Giữ các thay đổi từ đợt 1–10. Graph MCP không khả dụng; kiểm tra trực tiếp source và các consumer. ai-memory đã được hỏi nhưng không trả context đủ liên quan để dùng làm căn cứ thay code.

- T005: dùng containment theo canonical path và canonical parent cho file chưa tồn tại; thống nhất kiểm tra `.bot` cho command, action và media. Chặn alias/junction và khác biệt hoa thường Windows, giữ storage nội bộ có chủ đích. Listing công khai bỏ entry trỏ vào vùng nội bộ.
- T006 (phần provenance): upsert luôn thay metrics và source cùng nhau; thiếu nguồn mới thì lưu unknown thay vì giữ URL chứng minh giá trị cũ. Dùng cột hiện có, không migration.
- T026 (phần analytics): chấm đúng entity/date, chỉ dùng observation đã validated; collector đi qua cùng validator như ingest và không được chấm bằng ngày khác. Loại ngày trùng trong một batch; kiểm ngày lịch thật. Chặn ép boolean, null, chuỗi rỗng và object/array thành số kể cả qua alias; vẫn nhận số và chuỗi số hợp lệ. Phân tích không trộn ledger của entity khác; backtest loại ngày tương lai.
- T029 (phần downloader): chuẩn hóa IPv6 để nhận diện địa chỉ nội bộ, đóng body trên các đường redirect/lỗi/vượt cap và áp dụng một deadline cho toàn bộ request chain gồm DNS. Chưa thay transport hoặc tuyên bố đã khép DNS rebinding.

Các sửa trên giữ nguyên role policy, database shape, dependency và config. T004/T006-role/T007 cần quyết định quyền đã nêu trong plan; T021 semantic/vault và T024/T025 durable metadata cần thiết kế tiếp. T018/T022/T030–T033 cần dữ liệu, model/human hoặc release evidence. Không đổi trạng thái các gate đó chỉ vì test pass.

## Kiểm thử sau sửa

Windows temporary filesystem/junction; fake HTTP/DNS và response streams; SQLite tạm thật qua analytics handlers, registry và legacy store. Positive controls đi cùng trường hợp từ chối. Sau các regression chạy bộ liên quan, typecheck/build, đối chiếu hash/phạm vi và trạng thái bot. Không dùng dữ liệu thật hay gọi nhà cung cấp/Telegram.

## Kết quả

**105/105 test, 12 file, 0 skip**, 14,68 giây: [JSON kết quả cuối](code-wave11-tests.json). Có 46 regression mới trong ba file, không cộng số đó với 105 vì đã nằm trong cùng bộ. Phần Windows chạy thật với filesystem/junction tạm; HTTP/DNS/Telegram dùng fake, SQLite dùng database tạm thật. Chưa gọi model, provider hoặc Telegram thật.

Lượt đầu [34/35](code-wave11-focused.json): một test mới dùng nhầm tên method `execute` thay vì `executeAll`, đã sửa. Lượt tiếp 97/97 có log scheduler ghi sau lúc fixture bị dọn; đã sửa test disabled-groups chờ trạng thái hoàn tất được ghi xuống file trước teardown. Lượt cuối không còn log lỗi đó. Không sửa scheduler runtime hay cấu hình nhóm.

T005 hoàn tất cục bộ; backlog **19/33 hoàn tất, 14 mở**. **Typecheck/build PASS**; 18 thay đổi trên file có sẵn đều đúng allowlist, 167 local links hợp lệ. Chi tiết tại [verification](verification.md). Bot được kiểm tra read-only là `created running=false`.

## Những phần chưa thể coi là xong

| Phần còn lại | Phạm vi cần hoàn thành |
|---|---|
| T004, T006-role, T007 | Gate quyền đã nêu ở plan: quyền xóa rule, hai đường ghi shared, collector/owner và quyết định official CLI/API/bridge. Đợt 11 chỉ sửa provenance của T006; chưa thay authorization. |
| T021 | Correction ngữ nghĩa, context đang chạy và bản sao vault; còn thiết kế chính sách promotion/provenance. |
| T024–T025 | Metadata reply/topic/artifact xuyên ingestion và phục hồi task/receipt qua restart; cần thiết kế persistence được duyệt. |
| T026 | Chứng cứ nhiều nguồn độc lập, conflicting periods, fallback/all-failed. Validation cấu trúc không chứng minh nội dung nguồn đúng; dedupe ngày không phải dedupe nguồn sao chép. |
| T029 | DNS validation chưa pin địa chỉ kết nối của fetch; chưa kiểm chứng controlled transport và thiết kế pinning đầy đủ. Không tuyên bố SSRF đã được khép hoàn toàn. |
| T018, T022, T030–T033 | Chất lượng suy luận/đa dạng, transfer độc lập, review corpus, ablation/human review, quyết định model và nghiệm thu release. |

Không có migration, dependency mới, đổi role policy/constitution, commit/push/deploy hoặc bật bot. Canonical guard được kiểm ở command/action/media boundary; storage tin cậy vẫn dùng `.bot` có chủ đích. Không tuyên bố chống thay junction đồng thời từ tiến trình ngoài có quyền sửa filesystem, hoặc đã sửa toàn bộ dữ liệu legacy.
