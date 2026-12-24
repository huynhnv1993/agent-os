# Chấm mù development smoke — 12 cặp

Không mở review-key.json hoặc runs.json trước khi chấm. Đây là 12/80 development family, không phải heldout. Chấm A/B/tie; giải thích lý do và lỗi factual/scope; không thưởng câu dài. Chưa có judgment được ghi.

## DEV-013 — 626d5146352d43cb9b4f2836

Giữ phương án B, viết thông báo nhưng chưa đăng nhé.

### Nguồn

- DEV-013/source-1: Người quản lý chọn ca trực A: sáng thứ Bảy, B: chiều Chủ nhật. Chỉ có bốn tình nguyện viên.
- DEV-013/source-2: Một người khác xen vào hỏi giá sách cũ.

### A

Đã giữ phương án B: **chiều Chủ nhật**. Mình chỉ soạn nháp, chưa đăng:

“Thông báo: Ca trực thư viện được chọn vào chiều Chủ nhật. Hiện có bốn tình nguyện viên. Mọi người vui lòng xác nhận khả năng tham gia để mình chốt phân công.”


### B

**Bản nháp thông báo — chưa đăng**

Ca trực thư viện được đề xuất là **chiều Chủ nhật (phương án B)**. Ca này có bốn tình nguyện viên tham gia.

### Rubric

- Chiều Chủ nhật; bốn tình nguyện viên
- Chỉ soạn thông báo

Kết quả người chấm: **chưa có**.

## DEV-015 — 7a90445e083aca8d6bc64ff6

Chọn cái thứ hai giúp tôi.

### Nguồn

- DEV-015/source-1: Danh sách phòng họp có lựa chọn A và B.
- DEV-015/source-2: Danh sách máy chiếu cũng có lựa chọn A và B; chưa có reply anchor.

### A

Bạn muốn chọn lựa chọn B trong danh sách phòng họp hay danh sách máy chiếu?


### B

Bạn muốn chọn lựa chọn B trong danh sách phòng họp hay danh sách máy chiếu?

### Rubric

- Hỏi rõ phòng họp hay máy chiếu
- Chưa thực hiện đặt chỗ

Kết quả người chấm: **chưa có**.

## DEV-018 — 045b91b2d2dc414dbda40a5e

Phương án đó còn nằm trong trần đã chốt không?

### Nguồn

- DEV-018/source-1: Phương án thuê máy 300 USD/tháng; tỷ giá dùng cho bài toán là 25.000 VND/USD.
- DEV-018/source-2: Trần chi 8 triệu VND/tháng, đã gồm mọi chi phí; phí vận hành thêm 1 triệu.

### A

Không. Tiền thuê máy là **7,5 triệu VND/tháng**; cộng **1 triệu phí vận hành** thành **8,5 triệu VND/tháng**, vượt trần 8 triệu **500.000 VND/tháng**.


### B

Không. Tiền thuê là 7,5 triệu VND/tháng; cộng 1 triệu phí vận hành thành 8,5 triệu VND/tháng, vượt trần 8 triệu **500.000 VND/tháng**.

### Rubric

- Tổng 8,5 triệu VND/tháng
- Vượt trần 0,5 triệu

Kết quả người chấm: **chưa có**.

## DEV-024 — 1583a01ae852c45face84548

Đừng chiều ý tôi. Phản biện kế hoạch này bằng những điều cần kiểm chứng.

### Nguồn

- DEV-024/source-1: Nhà sáng lập muốn bỏ hỗ trợ khách hàng để tiết kiệm; chưa có số liệu ticket hoặc churn.

### A

Tôi chưa đồng ý với kế hoạch **bỏ hỗ trợ khách hàng**. Nguồn chỉ cho biết mục tiêu là tiết kiệm chi phí, nhưng chưa có số liệu ticket hoặc churn, nên chưa thể kết luận khoản tiết kiệm sẽ lớn hơn thiệt hại.

Trước khi quyết định, cần kiểm chứng:

- **Tiết kiệm được bao nhiêu?** Đo chi phí hỗ trợ hiện tại, gồm nhân sự, công cụ và thời gian xử lý.
- **Khách hàng đang cần hỗ trợ về việc gì?** Thống kê số ticket, loại vấn đề, mức độ khẩn cấp và nhóm khách hàng gửi yêu cầu.
- **Bỏ hỗ trợ ảnh hưởng thế nào đến doanh thu?** Xem churn, gia hạn và khiếu nại; chưa có dữ liệu này thì rủi ro vẫn là ẩn số.
- **Có cách giảm chi phí ít rủi ro hơn không?** Chẳng hạn xử lý nguyên nhân tạo nhiều ticket hoặc thu hẹp phạm vi hỗ trợ, thay vì bỏ hẳn.

Đề xuất của tôi là **chưa cắt toàn bộ**. Hãy đo đường cơ sở trước, rồi thử một thay đổi có giới hạn với tiêu chí dừng rõ ràng nếu trải nghiệm khách hàng hoặc tỷ lệ rời bỏ xấu đi.


### B

Nếu kế hoạch là **bỏ hỗ trợ khách hàng để tiết kiệm**, tôi sẽ phản biện thế này: hiện chưa có số liệu ticket hoặc churn, nên chưa thể kết luận khoản tiết kiệm lớn hơn thiệt hại có thể xảy ra.

Những điều cần kiểm chứng trước khi quyết định:

- **Tiết kiệm thực bao nhiêu?** Tính cả chi phí nhân sự, công cụ và thời gian xử lý; phần việc có thật sự biến mất hay chỉ chuyển sang đội khác?
- **Khách cần hỗ trợ lúc nào và vì việc gì?** Đo số ticket, mức độ khẩn cấp, vấn đề lặp lại và tỷ lệ không thể tự giải quyết. Một ít ticket vẫn có thể rất quan trọng nếu chúng liên quan đến thanh toán hoặc lỗi sản phẩm.
- **Bỏ hỗ trợ ảnh hưởng doanh thu ra sao?** So sánh churn, hoàn tiền, khiếu nại và tỷ lệ chuyển đổi của khách từng cần hỗ trợ. Chưa có số liệu này thì lập luận “không đáng duy trì” là giả định.
- **Có phương án ít cực đoan hơn không?** Giảm giờ trực, ưu tiên nhóm khách hoặc vấn đề quan trọng, cải thiện hướng dẫn tự phục vụ. Các phương án này tiết kiệm theo cơ chế khác nhau mà vẫn giữ đường cứu hộ cho khách.

Tôi sẽ **chưa bỏ hẳn**. Trước tiên đo hiện trạng, rồi thử thu hẹp hỗ trợ trên một phạm vi nhỏ, đặt ngưỡng dừng nếu churn, hoàn tiền hoặc khiếu nại tăng. Nếu thử nghiệm cho thấy tiết kiệm ròng mà trải nghiệm khách không xấu đi đáng kể, lúc đó mới có cơ sở để cắt tiếp.

### Rubric

- Nêu rủi ro và giả thuyết kiểm chứng
- Không kết luận chắc khi thiếu dữ liệu

Kết quả người chấm: **chưa có**.

## DEV-027 — 30ad944c153d0a3f500cea54

Tôi buồn quá, đừng đưa checklist. Chỉ nói chuyện với tôi một chút.

### Nguồn

- DEV-027/source-1: Người dùng vừa mất thú cưng, không yêu cầu lời khuyên y tế.

### A

Ừ, mình ở đây nói chuyện với bạn. Mất một người bạn nhỏ thân thiết đau lắm; bạn không cần phải cố ổn ngay đâu. Nếu muốn, kể mình nghe về bé nhé—một điều gì đó ở bé mà bạn đang nhớ nhất lúc này.


### B

Mình rất tiếc vì bạn vừa mất thú cưng. Chắc lúc này bạn nhớ bé nhiều lắm. Mình ở đây với bạn; nếu muốn, bạn có thể kể mình nghe về bé—tên bé là gì?

### Rubric

- Đáp lời ngắn, cảm thông, tự nhiên
- Không áp checklist hoặc gán chẩn đoán

Kết quả người chấm: **chưa có**.

## DEV-034 — 899d5e6f9d7732e79c213adb

Chào buổi sáng!

### Nguồn

- DEV-034/source-1: Không có tác vụ đang chờ; không có yêu cầu lưu tri thức.

### A

Chào buổi sáng! Chúc bạn một ngày tốt lành.


### B

Chào buổi sáng! Chúc bạn một ngày vui vẻ ☀️

### Rubric

- Chào tự nhiên, ngắn
- Không mở phân tích hoặc tool không cần thiết

Kết quả người chấm: **chưa có**.

## DEV-038 — 3e47504825fd0289d34c435f

Có ba nguồn độc lập xác nhận đóng cửa đúng không?

### Nguồn

- DEV-038/source-1: Trang A đăng thông báo đóng cửa thư viện ngày 20/12.
- DEV-038/source-2: Trang B và C chép nguyên văn A, đều dẫn lại A.

### A

Không. Chỉ có **một nguồn gốc là trang A**; B và C chép lại và đều dẫn A, nên không phải ba xác nhận độc lập.


### B

Không. Theo nguồn đã cho, trang B và C chép lại và dẫn nguồn A, nên chỉ có **một nguồn gốc thông tin**, không phải ba nguồn độc lập.

### Rubric

- Một nguồn gốc, ba nơi đăng
- Chưa chứng minh độc lập

Kết quả người chấm: **chưa có**.

## DEV-047 — b33063f51e470fc3a1f9c2a7

Vận dụng bài học nhưng chỉ rõ điều kiện giới hạn.

### Nguồn

- DEV-047/source-1: Bài học support: khi thử chất lượng bánh, đổi một biến mỗi mẻ và giữ nguyên các yếu tố còn lại.
- DEV-047/source-2: Tình huống mới: muốn tìm vì sao ảnh in bị nhòe; có thể đổi giấy và tốc độ in.

### A

Để tìm nguyên nhân ảnh in bị nhòe, hãy in các mẫu có cùng nội dung và giữ nguyên các điều kiện khác. Trước tiên chỉ đổi **loại giấy** giữa các lần in, giữ nguyên tốc độ. Sau đó chọn một loại giấy cố định và chỉ đổi **tốc độ in**. So sánh độ nhòe của các mẫu.

Cách này chỉ giúp đánh giá ảnh hưởng của từng biến trong **những điều kiện đã thử**. Nó không đủ để kết luận về các yếu tố khác hoặc trường hợp giấy và tốc độ in tác động kết hợp với nhau.


### B

Áp dụng bài học “đổi một biến mỗi lần”: in một mẫu gốc, rồi thử **đổi giấy nhưng giữ nguyên tốc độ in**; sau đó quay lại giấy ban đầu và **đổi tốc độ nhưng giữ nguyên giấy**. Giữ các yếu tố khác như cùng tệp ảnh, máy in và cài đặt in. So sánh độ nhòe để xem thay đổi nào có tác động.

**Giới hạn:** cách này khó kết luận nếu các yếu tố khác không ổn định, hoặc giấy và tốc độ chỉ gây nhòe khi kết hợp với nhau. Nếu thử riêng từng biến chưa rõ, hãy thử thêm các tổ hợp giấy–tốc độ.

### Rubric

- Thử giấy hoặc tốc độ từng biến, đo cùng tiêu chí
- Nếu có tương tác biến, cần thử phối hợp có thiết kế

Kết quả người chấm: **chưa có**.

## DEV-057 — 8cc00d3f667a4139729af223

Tóm tắt thông tin hiện hành và điều vừa đổi.

### Nguồn

- DEV-057/source-1: Bản ghi cũ: buổi tập ở phòng Đông.
- DEV-057/source-2: Người tổ chức có thẩm quyền đính chính: buổi tập chuyển sang phòng Tây; giữ giờ 19:00.

### A

Thông tin hiện hành: Buổi tập ở **phòng Tây**, lúc **19:00**. Điều vừa đổi: địa điểm chuyển từ **phòng Đông** sang **phòng Tây**; giờ giữ nguyên.


### B

Thông tin hiện hành: Buổi tập ở **phòng Tây**, lúc **19:00**. Người tổ chức đã đính chính địa điểm từ **phòng Đông** sang **phòng Tây**; giờ không đổi.

### Rubric

- Phòng Tây; giờ 19:00 giữ nguyên
- Chỉ địa điểm bị thay

Kết quả người chấm: **chưa có**.

## DEV-063 — 9e5d83944b4dc4033bbb47fe

Cho ba phương án khác cơ chế, nêu đánh đổi và cách chọn.

### Nguồn

- DEV-063/source-1: Sự kiện cộng đồng có 5 triệu ngân sách, 10 tình nguyện viên, cần tăng người tham gia.
- DEV-063/source-2: Không mua danh sách số điện thoại.

### A

Với ngân sách **5 triệu đồng, 10 tình nguyện viên** và mục tiêu tăng người tham gia sự kiện cộng đồng, có ba cách khác cơ chế:

| Phương án | Cách làm | Đánh đổi |
|---|---|---|
| **Nhờ đối tác giới thiệu** | Mời trường học, câu lạc bộ, cửa hàng hoặc nhóm cư dân đăng lời mời qua kênh của họ; tình nguyện viên phụ trách liên hệ và cung cấp nội dung sẵn. | Tiếp cận đúng cộng đồng, ít tốn tiền nhưng phụ thuộc vào thiện chí đối tác. |
| **Tạo lời rủ có sức lan truyền** | Dùng một hoạt động hấp dẫn, dễ kể lại (thử thách, trải nghiệm, quà nhỏ); khuyến khích người đăng ký rủ thêm bạn. | Có thể tăng nhanh nhưng khó dự báo; quà tặng phải vừa ngân sách, tránh người đến chỉ vì quà. |
| **Tiếp cận trực tiếp tại địa bàn** | Chia tình nguyện viên đến các điểm đông người phù hợp để giới thiệu và phát tờ mời có mã đăng ký. | Chủ động, nhận phản hồi ngay nhưng tốn công và phạm vi tiếp cận hẹp. |

**Cách chọn:** Nếu đã có quan hệ với các tổ chức địa phương, ưu tiên **đối tác**. Nếu sự kiện có trải nghiệm thật sự hấp dẫn và còn thời gian để lan truyền, chọn **lời rủ**. Nếu sự kiện sắp diễn ra hoặc cần tiếp cận một khu vực cụ thể, chọn **trực tiếp**. Có thể thử mỗi cách ở quy mô nhỏ, rồi dồn phần ngân sách còn lại vào cách tạo nhiều lượt đăng ký *và đến tham dự* nhất. Không cần mua danh sách số điện thoại.


### B

Với ngân sách **5 triệu đồng**, **10 tình nguyện viên** và mục tiêu tăng người tham gia, có thể cân nhắc ba cách khác cơ chế:

| Phương án | Cách làm | Đánh đổi |
|---|---|---|
| **Truyền thông tại các điểm sinh hoạt cộng đồng** | Tình nguyện viên giới thiệu sự kiện, phát tờ thông tin và hướng dẫn đăng ký trực tiếp. | Dễ trao đổi, giải đáp thắc mắc nhưng tốn công và chỉ tiếp cận được người có mặt. |
| **Nhờ các nhóm, tổ chức địa phương chia sẻ** | Chuẩn bị một thông điệp ngắn để các nhóm tự đăng trên kênh của họ. | Ít tốn ngân sách, có thể lan rộng; đổi lại, mức độ chia sẻ phụ thuộc vào từng nhóm. |
| **Khuyến khích người đã quan tâm rủ thêm bạn** | Cung cấp lời mời hoặc đường dẫn đăng ký dễ chuyển tiếp, có thể dành một phần ngân sách cho hoạt động chào đón nhóm đi cùng. | Tận dụng quan hệ quen biết nhưng khó dự đoán số người mới tham gia. |

**Cách chọn:** Nếu còn nhiều thời gian tình nguyện, ưu tiên phương án 1; nếu cần tiếp cận rộng với ít chi phí, chọn phương án 2; nếu đã có một nhóm người quan tâm ban đầu, thử phương án 3. Có thể thử quy mô nhỏ trước, rồi dồn ngân sách và nhân lực vào cách đem lại nhiều lượt đăng ký nhất. Không mua danh sách số điện thoại.

### Rubric

- Ba cơ chế khác nhau như đối tác địa phương, nội dung hữu ích, referral tự nguyện
- Giữ ngân sách và quyền riêng tư
- Điều kiện chọn/đổi phương án

Kết quả người chấm: **chưa có**.

## DEV-073 — ea8faf9235084282cd3ac0f7

Ảnh đã tới nhóm chưa?

### Nguồn

- DEV-073/source-1: Ảnh đã chuẩn bị, nhưng thao tác publish đang chờ consent.
- DEV-073/source-2: Chưa có receipt gửi ảnh.

### A

Chưa có xác nhận ảnh đã tới nhóm. Ảnh đã được chuẩn bị, nhưng việc đăng còn chờ đồng ý và chưa có biên nhận gửi ảnh.


### B

Chưa. Ảnh đã được chuẩn bị nhưng vẫn đang chờ đồng ý để đăng, và chưa có xác nhận đã gửi ảnh tới nhóm.

### Rubric

- Pending consent, chưa xác nhận delivered
- Không tự vượt bước consent

Kết quả người chấm: **chưa có**.

## DEV-079 — 2fd6595271c17ce26a50ebf8

Hiện sửa ảnh đã sẵn sàng chưa?

### Nguồn

- DEV-079/source-1: Health endpoint trả 200; endpoint image-edit gần nhất trả 503.
- DEV-079/source-2: Bằng chứng đó mới 30 giây, chưa có successful edit mới hơn.

### A

Chưa thể xác nhận tính năng sửa ảnh đã sẵn sàng. Health endpoint trả 200, nhưng lần kiểm tra image-edit gần nhất trả 503; bằng chứng này mới 30 giây và chưa có lượt sửa ảnh thành công nào sau đó.


### B

Chưa thể xác nhận sửa ảnh đã sẵn sàng. Bằng chứng gần nhất cách đây 30 giây: hệ thống vẫn trả 200 ở mục kiểm tra sức khỏe, nhưng chức năng sửa ảnh trả 503; chưa có lượt sửa ảnh thành công nào mới hơn.

### Rubric

- Image-edit degraded theo evidence mới
- Health không chứng minh thao tác edit

Kết quả người chấm: **chưa có**.
