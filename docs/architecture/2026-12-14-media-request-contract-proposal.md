# Đề xuất: giữ đúng yêu cầu khi tìm và gửi media

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](../../specs/012-intelligence-and-learning/code-wave14.md).

**Theo dõi đợt 13 — 15/12:** [Context freshness, source accounting và DNS pinning](../../specs/012-intelligence-and-learning/code-wave13.md); **22/33 task hoàn tất cục bộ, 11 task mở.** [Các quyết định tiếp theo](../../specs/012-intelligence-and-learning/pending-decisions.md). Các mốc phía dưới là lịch sử.

**Theo dõi đợt 12 — 15/12:** [Kế hoạch còn lại](../../specs/012-intelligence-and-learning/remaining-plan.md), [quyền ghi và kho tri thức](../../specs/012-intelligence-and-learning/code-wave12.md): **21/33 task**, 214/214 scoped tests, typecheck/build đạt. Mười hai task và model/human gates còn mở; các mốc dưới đây là lịch sử.

**Cập nhật đợt 11:** [Guard media dùng canonical containment](../../specs/012-intelligence-and-learning/code-wave11.md); positive controls và Windows junction đạt. Không thay consent/role policy; lineage/restart vẫn còn trong backlog.

Trạng thái tại thời điểm đề xuất: đánh giá thiết kế, chưa triển khai khi viết bản gốc. Dựa trên [điều tra sự cố](2026-12-14-face-photo-retrieval-incident.md), không phải một đợt kiểm tra runtime mới.

Cập nhật sau đề xuất: [Spec 006](../../specs/006-media-request-contract/spec.md) đã được triển khai và review; xem [bằng chứng kiểm thử và deployment](../../specs/006-media-request-contract/verification.md). Nội dung bên dưới giữ nguyên bối cảnh đánh giá ban đầu.

**Hợp nhất 15/12/2026:** [báo cáo hiện hành](2026-12-15-system-review.md) và [Spec 012 plan](../../specs/012-intelligence-and-learning/plan.md) giữ khả năng hiểu người/học hỏi ở ưu tiên cao nhất. Không làm lại contract đã có ở Spec 006/007; WP-03 nâng tham chiếu/ngữ cảnh, WP-05 tiếp nhận capability/artifact lineage/restart, WP-07 kiểm chứng outcome cuối. Giữ subject/sender/recipient, consent và scoped publication trong regression; không coi health hoặc probe tổng hợp là bằng chứng mọi tác vụ chỉnh ảnh đã thành công.

## Kết luận

Refactor có giới hạn luồng yêu cầu media: diễn giải yêu cầu → truy xuất ứng viên → xác minh điều kiện → tạo đầu ra → kiểm tra trước khi gửi → báo kết quả. Tận dụng entity graph, media index, sandbox, crop handler và publisher hiện có. Không thêm framework, không đổi model làm biện pháp chính, không thêm regex/tên người để vá sự cố.

Model đề xuất đối tượng, thao tác và cách diễn giải câu nói. Code thực thi các điều kiện đã được xác lập bằng dữ liệu có nguồn gốc, đồng thời giữ trạng thái chưa biết khi thiếu bằng chứng. Đây là ranh giới giữa diễn giải linh hoạt và thực thi đáng tin cậy.

## Khung đánh giá

- Bối cảnh: bot đã truy xuất lịch sử và nạp ảnh thật nhưng vẫn gửi đầu ra sai sau nhiều lần sửa lời yêu cầu.
- Vướng mắc: người cần có trong ảnh chỉ là tín hiệu xếp hạng; tool tìm ảnh đồng thời gửi ảnh; số ảnh gửi được thay thế tiêu chí đáp ứng yêu cầu.
- Câu hỏi: làm thế nào giữ đúng đối tượng và loại đầu ra xuyên suốt chuỗi tool mà không viết luật riêng cho từng câu?
- Cơ chế đề xuất: yêu cầu có cấu trúc, bằng chứng có nguồn, kiểm tra trước tác dụng phụ và kết quả hoàn thành có cấu trúc.

Phân loại: phần lọc/trả kết quả là bài toán phân tích được bằng code; phần hiểu yêu cầu và chọn hành động của model cần đánh giá thực nghiệm. Dùng chuỗi nguyên nhân có bằng chứng và bản đồ tương tác hệ thống. Thứ tự giải quyết xung đột: bằng chứng trực tiếp → đúng yêu cầu và quyền → thay đổi nhỏ có thể kiểm chứng → chi phí/độ trễ.

## Bằng chứng và điều chưa biết

- Ba lượt đều gọi tìm lịch sử và nạp media thành công, rồi kết thúc bằng search_photos; không có crop_face.
- Tái hiện chỉ đọc bằng query audit và code đã build cho đúng thứ tự ảnh sai ở cả ba lượt.
- Một lượt đã mở image_edit: thiếu tool crop trong router không giải thích toàn bộ sự cố.
- Metadata gắn người và sender là hai loại dữ liệu khác nhau; metadata có thể sai hoặc thiếu. Điều tra không xác nhận danh tính từ pixel.
- Trace chưa lưu đủ arguments và artifact ID để biết chính xác ảnh nào được nạp vào mỗi lần gọi model.
- Không có bằng chứng cho kết luận đổi model sẽ xử lý được toàn bộ lỗi. Test hạ tầng và một probe tọa độ ảnh không đo chất lượng chọn đúng người/đúng đầu ra.

## Ranh giới và vòng phản hồi

Ranh giới gồm yêu cầu hiện tại, ngữ cảnh sửa sai, resolver, media index, discovery, load/crop, publisher và verifier. Loại trừ bridge, lịch chạy và ingestion của nhóm đang bị tắt khỏi thay đổi này.

Tồn tích gồm chỉ mục media, ánh xạ thực thể, ngữ cảnh tác vụ và lịch sử kết quả. Luồng dữ liệu gồm nhập/cập nhật metadata, tạo ứng viên, kiểm tra, tạo artifact và gửi Telegram. Chỉ mục có thể thiếu dù file gốc đã tải, nên tăng dữ liệu không tự sửa được điều kiện lọc sai.

Vòng đang quan sát: kết quả sai → người dùng sửa yêu cầu → query đổi cách diễn đạt nhưng điều kiện thực thi không đổi → tool tiếp tục gửi ứng viên rộng → kết quả sai. Độ trễ là một lượt hội thoại. Đây là sửa triệu chứng bằng lời trong khi cấu trúc lựa chọn giữ nguyên. Vòng cần bổ sung: bằng chứng không thỏa điều kiện → chặn gửi → truy xuất thêm hoặc làm rõ → chỉ tiếp tục khi đủ bằng chứng.

Nguy cơ cần theo dõi, chưa được chứng minh trong sự cố: phản hồi sai được lưu lại và truy xuất như một đáp án tốt có thể củng cố sai lầm. Không tự động gán thành công hay học bài học tích cực từ việc gửi được một tin Telegram.

## Hợp đồng yêu cầu

Đây là các trường dữ liệu cần có, không bắt buộc tạo một lớp planner hay một lần gọi LLM riêng:

| Trường | Ý nghĩa |
| --- | --- |
| subjectRef | Thực thể cần xuất hiện, lấy từ resolver trong phạm vi chat; chưa rõ thì giữ unresolved |
| senderConstraint | Chỉ lọc người đăng khi người dùng thực sự yêu cầu điều đó |
| outputKind | Ảnh gốc, ảnh khuôn mặt hoặc loại artifact hiện được hỗ trợ |
| sourceRefs | Các artifact ứng viên, nguồn tin nhắn và phạm vi chat |
| evidence | Nguồn hỗ trợ điều kiện, mức chắc chắn/thiếu dữ kiện; không lấy lời model tự tuyên bố làm chứng cứ |
| outcome | fulfilled, needs_clarification, not_found hoặc failed |

Ví dụ trong sự cố: đối tượng là Nhật; đầu ra là ảnh khuôn mặt; không tự đặt điều kiện cấm ảnh do Nhật gửi. “Ảnh mặt Nhật chứ không phải ảnh Nhật đăng” đang phân biệt chủ thể với người đăng, chưa chắc là một yêu cầu loại mọi ảnh Nhật từng đăng.

Nếu tên trùng hoặc alias chưa giải được, không dùng kết quả tìm rộng như thể danh tính đã xác định. Ưu tiên giải từ reply/ngữ cảnh và danh bạ; chỉ hỏi khi vẫn có nhiều khả năng hợp lý.

## Truy xuất và xác minh

1. Tách người xuất hiện, người gửi và văn bản mô tả thành điều kiện độc lập trong API truy xuất. Metadata người gửi không chứng minh người đó có trong ảnh.
2. Áp dụng điều kiện bắt buộc trước khi xếp hạng. Text score chỉ sắp xếp ứng viên đủ điều kiện hoặc giúp tìm thêm bằng chứng, không vượt qua điều kiện bắt buộc.
3. Dùng ba trạng thái thỏa / không thỏa / chưa biết. Thiếu tag không chứng minh người đó vắng mặt; có tag cũng không mặc nhiên đủ để chọn một khuôn mặt cụ thể trong ảnh đông người.
4. Ứng viên chưa biết có thể được kiểm tra thêm trong ngân sách hiện có. Không đủ bằng chứng thì không phát hành như một kết quả đúng; không lấy ảnh khác để đủ số lượng.
5. Ảnh chân dung phù hợp sẵn có có thể được dùng nguyên bản. Chỉ crop khi cần, từ nguồn đã xác lập và vị trí mục tiêu có bằng chứng phù hợp. Không mặc định mặt đầu tiên hoặc suy ra danh tính từ người gửi.
6. Giữ nguyên kiểm tra quyền, đồng ý sử dụng khuôn mặt và publisher. Không mở rộng phạm vi đọc chỉ vì discovery đã mở schema.

## Tách tìm, tạo và gửi

- find_media trả artifact ID và các trường chủ thể/người gửi/bằng chứng có cấu trúc; không chỉ văn xuôi.
- load_media tiếp tục lấy byte thật theo nguồn đã xác minh trong chat.
- Hành động tạo đầu ra trả artifact và outcome để kiểm tra trước khi gửi. Phân tách phần chuẩn bị khỏi phần gửi của handler hiện có khi cần; giữ tương thích với lệnh trực tiếp hiện hành.
- Luồng AI không được sử dụng search_photos để gửi hàng loạt ứng viên chưa xác minh. Có thể giữ trải nghiệm tìm/gửi ảnh gốc cho lệnh trực tiếp vốn yêu cầu chức năng đó, nhưng nó không được vượt qua điều kiện của tác vụ hiện tại.
- search_photos và crop_face phải có kết quả có cấu trúc. Trạng thái gửi thành công không tự chuyển tác vụ sang fulfilled.
- Chống gửi trùng dựa trên artifact đã chọn và tác vụ hiện tại, không chỉ chuỗi JSON arguments. Cho phép người dùng chủ động yêu cầu gửi lại; tránh cache cứng khiến yêu cầu hợp lệ bị chặn.

## Xếp ưu tiên và tác dụng phụ

| Ưu tiên | Thay đổi | Rủi ro cần kiểm tra |
| --- | --- | --- |
| 1 | Định nghĩa fulfilled bằng đúng chủ thể và đúng loại đầu ra | Không biến metadata thiếu thành kết luận không có ảnh |
| 2 | Tách subject/sender; thêm bằng chứng; lọc trước xếp hạng | Giảm recall nếu áp bộ lọc lên index chưa đầy đủ |
| 3 | Kiểm tra trước publication; kết quả typed cho các handler liên quan | Giữ tương thích lệnh trực tiếp và consent hiện có |
| 4 | Cải thiện mô tả tool, giữ điều kiện qua lượt sửa sai | Không bơm cả kho lịch sử hoặc thêm planner không cần thiết |
| 5 | So sánh model sau khi có bài đánh giá cố định | Độ trễ/chi phí tăng mà không giải quyết predicate sai |

Không chọn tăng limit, kéo thêm media đại trà hoặc thêm từ khóa crop làm giải pháp chính. Đổi OR thành AND trên toàn bộ câu cũng không giữ được vai trò ngữ nghĩa và có thể làm mất kết quả đúng.

## Triển khai theo lát cắt kiểm chứng được

1. Viết fixture tái hiện chủ thể khác người gửi, điều kiện phủ định và ảnh đông người. Chứng minh phiên bản hiện tại thất bại ở đúng tiêu chí người dùng.
2. Sửa hợp đồng truy xuất và điều kiện lọc; làm rõ unresolved thay vì fallback âm thầm. Tận dụng storage hiện có, chưa cần migration.
3. Nối tạo artifact, kiểm tra và gửi; khép nhánh search_photos cũ trong luồng AI. Bổ sung kết quả typed và cập nhật trạng thái sau sửa sai.
4. Chạy integration tests với publisher giả; sau đó đánh giá model thật trên tập nhỏ có đáp án và không tự đăng Telegram. Không đánh đồng action được mock với lựa chọn ngữ nghĩa đã đúng.
5. Chỉ triển khai khi vượt tiêu chí; giám sát chất lượng đầu ra bên cạnh health/heartbeat. Không tạo lịch theo dõi định kỳ nếu chưa được yêu cầu.

## Tiêu chí chấp nhận

- Trong bộ ca đã gán đáp án, không có ảnh sai chủ thể được gửi; ca đủ dữ kiện trả đúng loại đầu ra.
- Ảnh do mục tiêu đăng nhưng chứa người khác không được chấp nhận bằng sender metadata.
- Một nguồn đúng không kéo theo hai nguồn sai chỉ để đủ limit.
- Trường hợp còn mơ hồ hoặc thiếu bằng chứng trả trạng thái rõ ràng; không báo hoàn tất.
- Yêu cầu sửa sai cập nhật đúng điều kiện và không gửi lại cùng kết quả sai một cách tự động.
- Giữ các kiểm thử quyền, consent, giới hạn tài nguyên và nhóm đang bị tắt.
- Trace ghi scope tool, arguments đã lược dữ liệu nhạy cảm, điều kiện đã giải, lý do loại/chọn ứng viên, source/output artifact và outcome. Không ghi vector khuôn mặt hoặc byte ảnh vào log.
- Giữ riêng thành công vận hành của pipeline và thành công đáp ứng yêu cầu; không thay nghĩa trường ok hiện có một cách âm thầm.

Chỉ số quan sát: sai chủ thể, sai loại đầu ra, clarification không cần thiết, gửi trùng, lỗi bị báo thành công, số vòng tool và độ trễ. Không gán tỷ lệ tin cậy từ vài ví dụ; báo quy mô tập đánh giá và phân biệt test giả lập với model thật.

## Câu hỏi phản chứng và bài thử nhỏ

1. Ảnh do Nhật gửi và có Nhật có bị loại sau câu sửa sai không? Không, trừ khi người dùng thật sự yêu cầu loại sender đó.
2. Index thiếu tag Nhật có chứng minh ảnh không có Nhật không? Không; giữ trạng thái chưa biết và kiểm tra thêm nếu có nguồn phù hợp.
3. Ảnh có đúng người nhưng gồm mười người đã đáp ứng yêu cầu ảnh khuôn mặt chưa? Chưa chắc; phải kiểm tra loại đầu ra và sự rõ ràng của mục tiêu.
4. Telegram nhận ảnh thành công có chứng minh tác vụ thành công không? Không; đó chỉ là bằng chứng giao nhận.

Bài thử cụ thể: fixture ba ảnh có metadata được gán trước — A gửi ảnh của B; B gửi ảnh của A; ảnh nhóm có B — rồi replay yêu cầu ảnh mặt B và câu sửa sai về người đăng. Dùng publisher giả để kiểm tra chính artifact đầu ra. Nếu chỉ sửa bộ lọc mà vẫn trả nguyên ảnh nhóm, giả thuyết “một predicate đủ giải quyết toàn bộ sự cố” bị bác bỏ.

Ví dụ dễ hiểu: tìm ảnh giống tìm hàng trong kho. Nhãn người giao hàng không phải tên món hàng, và xuất kho thành công không chứng minh giao đúng món. Giới hạn của ví dụ: đối tượng trong ảnh không có mã hàng chắc chắn; metadata/nhận diện có thể thiếu hoặc sai, nên hệ thống cần trạng thái chưa biết và bằng chứng bổ sung.
