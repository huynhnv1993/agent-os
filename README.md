# 🤖 Telegram Bot "Cục Súc" (Local Agent)

**Kho Telegram theo tài khoản — Spec 013:** thêm archive riêng cho các nhóm tài khoản đã tham gia, kể cả khi bot không có mặt: nguyên văn, phiên bản chỉnh sửa, tombstone, media streaming, checkpoint và phân tích thống kê cục bộ. Mặc định tắt; giữ nguyên danh sách nhóm bị tắt và không nhập dữ liệu vào RAG chung. [Thiết kế](specs/013-account-group-archive/spec.md), [cấu hình/vận hành](specs/013-account-group-archive/operations.md), [kiểm chứng](specs/013-account-group-archive/verification.md). Mã mới chưa deploy. Bot đã được khởi chạy lại bằng image cũ, không phải bản Wave 14/Spec 013; [bằng chứng lần khởi chạy](specs/004-temporary-group-disable/startup-2026-12-15.json). Các trạng thái “bot dừng” bên dưới là ghi nhận lịch sử từng đợt.

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](specs/012-intelligence-and-learning/code-wave14.md).

**Lịch sử đợt 13:** [DNS pinning, context còn hiệu lực và nguồn sao chép](specs/012-intelligence-and-learning/code-wave13.md). **22/33 task hoàn tất cục bộ, 11 task mở.** Bot vẫn dừng. [Các quyết định cần chốt](specs/012-intelligence-and-learning/pending-decisions.md) cho phần nâng cấp tiếp theo.

**Lịch sử đợt 12:** [Kế hoạch và triển khai](specs/012-intelligence-and-learning/remaining-plan.md), [kết quả](specs/012-intelligence-and-learning/code-wave12.md): khép quyền xóa rule/ghi shared observations, chặn stale embedding writes và retired promotion. **214/214 tests, typecheck/build PASS; 21/33 task hoàn tất, 12 mở.** Bot vẫn dừng.

**Lịch sử đợt 11:** [Đã sửa canonical path, analytics/provenance và downloader](specs/012-intelligence-and-learning/code-wave11.md); **105/105 tests**, 0 skip. T005 hoàn tất: **19/33 task**, còn 14; bot vẫn dừng.

**Lộ trình hiện hành — 15/12/2026:** ưu tiên cao nhất là trí tuệ, hiểu người, tương tác linh hoạt và học từ kho tri thức. Xem [báo cáo hợp nhất](docs/architecture/2026-12-15-system-review.md), [kế hoạch](specs/012-intelligence-and-learning/plan.md), [33 task](specs/012-intelligence-and-learning/tasks.md) và [verification](specs/012-intelligence-and-learning/verification.md). Hoàn tất cục bộ **22/33 task**; T024 đã thêm metadata/reply chain; còn artifact-content resolution/runtime acceptance. Kiểm chứng đợt 7: 102/102 scoped tests; 49/49 kiểm tra cuối, không cộng hai bộ. Chưa deploy; bot giữ trạng thái tạm tắt. Gate quyền, correction/transfer, heldout và human evaluation còn mở. T028 bổ sung timing từ lúc nhận lượt, queue/phase percentiles và thiết kế deadline/cancellation; 66/66 scoped tests, typecheck/build đạt. Chính sách queue mới chưa bật. Đợt 9 khóa 120 tình huống synthetic 80/40, thêm [CLI đánh giá và blind review](specs/012-intelligence-and-learning/evaluation-tooling.md): 14/14 scoped tests và 6/6 kiểm tra CLI mock đạt. T030 còn review tính độc lập family/nguồn; model smoke đợt 14 đã chạy, human review còn mở. Đợt 10 sửa tái dùng bài học đã thu hồi/sửa phiên bản: [learning transfer](specs/012-intelligence-and-learning/learning-transfer.md), 119/119 scoped tests và ablation component đạt; chưa nghiệm thu independent transfer.

Telegram bot chạy trên Windows/Docker, dùng **official CLI hoặc API/bridge do chủ dự án cấu hình với xác thực hợp lệ** theo constitution đã duyệt. Các chức năng chính:

1. **Mọi thành viên trong nhóm đều chat được với "Cục Súc"** — gọi `"Cục Súc <câu hỏi>"`, `"cuc suc ..."`, `@BotUsername`, reply tin nhắn của bot, hoặc `/ask <câu hỏi>`.
2. **Rule & Memory riêng cho từng thành viên** — mỗi member có file `.bot/members/<userId>/RULES.md` và `MEMORY.md` tách biệt (dùng `/myrule`, `/mymem`, hoặc nói tự nhiên `"Cục Súc nhớ giúp mình..."`).
3. **Luôn lắng nghe toàn bộ nhóm, tự tóm tắt & tối ưu bộ nhớ dài hạn** — ghi log hội thoại hàng ngày, tự động tóm tắt thông tin quan trọng vào `.bot/groups/<chatId>/LONG_TERM_MEMORY.md`, và tự nén/lưu archive khi bộ nhớ dài vượt ngưỡng.
4. **Đăng ảnh, video, file, link vào nhóm (miễn bot có quyền Admin)** — hỗ trợ `/postlink`, `/postphoto`, `/postvideo`, `/postfile` (từ folder sandbox, URL `https://`, reply tin nhắn, hoặc gửi trực tiếp kèm caption).
5. **Truy cập folder chỉ định qua Sandbox** — giới hạn thao tác trong `SANDBOX_ROOT`, kiểm tra traversal/symlink và vùng nội bộ `.bot/`. Review 15/12 đã tái hiện lỗi chặn `.BOT` trên Windows; xem F2 trong báo cáo hợp nhất và WP-06 trong kế hoạch sửa.

---

## 1. Chuẩn bị trên Telegram (BẮT BUỘC)

1. Mở Telegram → chat `@BotFather` → `/newbot` → đặt tên `Cục Súc` → lấy `TELEGRAM_BOT_TOKEN`.
2. **BẮT BUỘC tắt Privacy Mode để bot luôn lắng nghe mọi tin nhắn trong nhóm & nhận từ khóa `"Cục Súc ..."`:**
   - Chat `@BotFather` → `/setprivacy` → chọn bot của bạn → chọn **`Disable`**.
   - *(Nếu đã thêm bot vào nhóm từ trước khi tắt Privacy Mode, hãy gỡ bot khỏi nhóm rồi thêm lại để Telegram áp dụng cài đặt mới.)*
3. Thêm bot vào nhóm Telegram và cấp quyền **Administrator** cho bot (để bot được phép đăng ảnh, video, file, link vào nhóm).
4. Lấy Telegram User ID của bạn (nếu muốn chat riêng DM với bot) qua `@userinfobot`.

---

## 2. Cấu hình `.env`

Copy file mẫu:
```powershell
Copy-Item .env.example .env
```

Chỉnh các biến quan trọng trong `.env`:
```env
TELEGRAM_BOT_TOKEN=123456789:ABC...
BOT_WAKE_NAME=Cục Súc
SANDBOX_ROOT=C:\Users\<YourUser>\Documents\BotWorkspace
OWNER_TELEGRAM_IDS=123456789
AI_CLI_PROVIDER=gemini

# Tự lắng nghe & tóm tắt bộ nhớ dài hạn của nhóm
AUTO_SUMMARY_ENABLED=true
AUTO_SUMMARY_MIN_MESSAGES=20
AUTO_SUMMARY_INTERVAL_MINUTES=15
MEMORY_COMPACT_MAX_CHARS=12000
```

### Đổi AI CLI model theo tài khoản hiện có trên máy
- `AI_CLI_PROVIDER=gemini` (mặc định — chạy `gemini` CLI đã đăng nhập sẵn, chế độ `--approval-mode plan` an toàn).
- `AI_CLI_PROVIDER=codex` (chạy `codex exec --sandbox read-only`).
- `AI_CLI_PROVIDER=claude` (chạy `claude -p`).
- Để trống `AI_CLI_MODEL` để dùng model mặc định của tài khoản CLI hiện tại.

---

## 3. Chạy & Kiểm thử

```powershell
# Kiểm tra gọi official CLI trên máy (không cần Telegram token)
npm run test:cli

# Chạy bộ unit tests
npm test

# Kiểm tra TypeScript & build
npm run typecheck
npm run build

# Chạy bot (dev auto-reload)
npm run dev

# Hoặc chạy production build
npm start
```

---

## 4. Danh sách lệnh

### Cho MỌI thành viên trong nhóm

**Tóm tắt hội thoại** — Gọi bot và nêu số tin, ví dụ `Cục Súc tóm tắt 40 tin nhắn trước`. Khi trả lời trực tiếp yêu cầu của một thành viên và nhờ bot làm thay, bot lấy mốc ngay trước tin yêu cầu gốc. Nếu đổi số lượng trong yêu cầu mới, bot dùng mốc tin mới.

Bot chỉ đọc văn bản đã lưu của nhóm hoặc chủ đề đang hỏi. Cuối bản tóm tắt có số tin dùng được trên số tin yêu cầu. Tin bị giới hạn quyền, có phiên bản mâu thuẫn hoặc vượt ngân sách sẽ được bỏ qua. Tìm theo từ khóa vẫn xếp theo độ liên quan. [Chi tiết và giới hạn](specs/045-telegram-history-recap/verification.md).

| Lệnh / Cách gọi | Chức năng |
|---|---|
| `Cục Súc <nội dung>` / `cuc suc <nội dung>` / `@Bot` / Reply / `/ask` | Chat AI (tự nạp Rule/Memory nhóm + Bộ nhớ dài hạn nhóm + Rule/Memory riêng của bạn) |
| `/myrule` / `/myrule add <text>` / `/myrule set <md>` / `/myrule clear confirm` | Quản lý **rule riêng** của bạn (member gõ `/rule ...` cũng tự trỏ về rule riêng) |
| `/mymem` / `/mymem add <text>` / `/mymem search <q>` / `/mymem clear confirm` | Quản lý **bộ nhớ riêng** của bạn (member gõ `/mem ...` cũng tự trỏ về memory riêng) |
| `/postlink <https://...> [mô tả]` | Đăng link vào nhóm (yêu cầu bot có quyền Admin) |
| `/postphoto <path\|url> [chú thích]` | Đăng ảnh vào nhóm (hoặc reply/gửi ảnh kèm `/postphoto`) |
| `/postvideo <path\|url> [chú thích]` | Đăng video vào nhóm (hoặc reply/gửi video kèm `/postvideo`) |
| `/postfile <path\|url> [chú thích]` | Đăng file/tài liệu vào nhóm (hoặc reply/gửi file kèm `/postfile`) |
| `/groupmem` | Xem bộ nhớ dài hạn mà bot đã tự động tóm tắt từ cuộc trò chuyện nhóm |
| `/status` / `/help` | Kiểm tra trạng thái lắng nghe, bộ đệm tóm tắt, quyền Admin & hướng dẫn |

### Chỉ dành cho ADMIN nhóm (và Owner trong DM)
| Lệnh | Chức năng |
|---|---|
| `/sync [hours\|all\|resume\|status]` | [Admin] Đồng bộ lịch sử tin nhắn nhóm phân trang qua MTProto (lưu `transcript` + SQLite) |
| `/mediadl [all\|photo\|video\|doc\|voice]` | Tải media (reply 1 file bất kỳ hoặc [Admin] kéo hàng loạt về `workspace/downloads/`) |
| `/summarize` | Ép tóm tắt ngay các tin nhắn đang đệm trong nhóm vào bộ nhớ dài hạn |
| `/ls [dir]` / `/read <path>` / `/write <path>\n<content>` / `/mkdir <path>` | Truy cập, đọc/ghi file trong thư mục sandbox chỉ định |
| Gửi ảnh/video/file kèm caption `/save <đường_dẫn>` | Lưu trực tiếp vào thư mục sandbox trên máy tính |
| `/rule [add\|set\|clear confirm]` | Quản lý **RULES chung** áp dụng cho toàn nhóm |
| `/mem [add\|search\|set\|clear confirm]` | Quản lý **MEMORY chung** của toàn nhóm |

---

## 6. Chạy trên Docker (`v17.0`)

Repo đã hỗ trợ chạy container Linux Debian 24 (`Dockerfile` + `docker-compose.yml`) với đầy đủ `ffmpeg`, `onnxruntime-node`, `sharp`, `@google/gemini-cli`, volume bền vững `./workspace:/app/workspace` (để mở trực tiếp file/media đã tải ngay trên máy host) và `ml_models_cache:/home/node/.cache`.

### Khởi chạy nhanh (PA3 mặc định — Gemini CLI OAuth mount)
```powershell
Copy-Item .env.docker.example .env.docker
# Điền TELEGRAM_BOT_TOKEN, MTPROTO..., và trỏ GEMINI_OAUTH_DIR=C:\Users\<User>\.gemini trong .env.docker
docker compose up -d --build
docker compose logs -f bot
```

Trang quản trị chạy cùng bot trong container: mở **http://127.0.0.1:59009/** sau khi bot khởi động. Compose publish `127.0.0.1:59009:59009`; server nghe `0.0.0.0:59009` bên trong container, cổng trên host chỉ mở ở loopback. Image có sẵn toàn bộ giao diện. Không cần chạy thêm `npm run admin` trên Windows.

`restart: unless-stopped` khởi động lại cả bot và console khi Docker Engine chạy lại. Trên Windows, bật **Start Docker Desktop when you sign in** nếu muốn Docker tự chạy sau đăng nhập. Nếu đã chủ động Stop container, cần Start lại hoặc chạy `docker compose up -d`. Thay đổi Compose/image cần `docker compose up -d --build`; nút Restart không áp dụng cấu hình mới. Healthcheck hiện kiểm tra heartbeat bot; kiểm tra thêm trang quản trị để xác nhận HTTP đã sẵn sàng. Xem [Spec 028](specs/028-docker-admin-console/verification.md) cho bản triển khai và cách quay lại.

### Đổi giữa 3 Phương án AI trong Docker (chỉnh `.env.docker`)
1. **PA3 *(Mặc định)* — CLI-in-Container:** `AI_CLI_PROVIDER=gemini` (mount `GEMINI_OAUTH_DIR` vào `/home/node/.gemini`).
2. **PA1 — OpenAI-Compatible API / Proxy / Ollama:** đặt `AI_CLI_PROVIDER=openai-compatible`, `OPENAI_BASE_URL=...`, `OPENAI_API_KEY=...`, `OPENAI_CHAT_MODEL=...` (hoặc `AI_CLI_PROVIDER=gemini-api`).
3. **PA2 — Host Bridge (Antigravity, Claude Code & Codex CLI):** trên máy Windows/macOS/Linux host chạy `npm run host-bridge` (tự build & mở cổng `18923`). Trong `.env.docker` đặt `AI_CLI_PROVIDER=agy-bridge`, `IMAGE_GEN_PROVIDER=agy-bridge`, `AGY_BRIDGE_URL=http://host.docker.internal:18923`, `AGY_BRIDGE_TOKEN=...`.

### Cấu hình đa Provider & Điều phối theo khâu (`provider-routing.json`)
- **`workspace/.bot/provider-routing.json` là file cấu hình runtime theo từng máy**, cố ý **không commit lên Git** để tránh xung đột hoặc lộ cấu hình cá nhân.
- Khi clone repo mới và mở Web Admin (**http://127.0.0.1:59009/#config** → tab **Điều phối (Routing)**), hệ thống tự sinh danh sách đầy đủ 7 provider mặc định: `agy-bridge`, `claude-bridge`, `codex-bridge`, `openai-compatible`, `gemini-api`, `gemini-proxy`, `claude-api` (và tự merge provider mới nếu máy đã có file cũ).
- Hướng dẫn nhanh cho 3 Host Bridge (dùng chung daemon `npm run host-bridge`, cổng `18923`):
  - **`agy-bridge` (Antigravity CLI):** đăng nhập `agy` trên máy host; model gợi ý `gemini-4-hydrogen-low` / `medium` / `high`.
  - **`claude-bridge` (Claude Code CLI):** dùng `claude.exe` (không phải app Desktop GUI); đăng nhập bằng `claude auth login`; model gợi ý `sonnet`, `opus`, `haiku`. Bridge chạy `ClaudeCliPool` tối giản (tắt MCP/tools/hooks cá nhân).
  - **`codex-bridge` (OpenAI Codex CLI):** đăng nhập `codex` trên máy host; model gợi ý `default` (tự chọn theo tài khoản ChatGPT) hoặc `gpt-6-astra`. Bridge chạy `CodexCliPool` với `--ignore-user-config --ignore-rules --ephemeral --sandbox read-only -o <tmp>` để tránh model không hỗ trợ và trả output sạch.
  - Mỗi khi cập nhật code bridge trên máy host, nhớ **dừng và chạy lại `npm run host-bridge`** để nạp route mới.

### Chế độ Headless Observe & Kéo dữ liệu từ CLI
```powershell
npm run observe                                         # Chỉ lắng nghe MTProto realtime -> transcript + SQLite
npm run observe -- --sync-chat -100123456 --all         # Kéo toàn bộ lịch sử tin nhắn nhóm
npm run observe -- --download-media -100123456 --type all --limit 200
```

---

## 5. Cấu trúc lưu trữ trong `SANDBOX_ROOT`

```text
<SANDBOX_ROOT>/
├── (các file & thư mục công việc của bạn)
└── .bot/
    ├── RULES.md                              # Rule chung của nhóm (Admin)
    ├── MEMORY.md                             # Bộ nhớ chung của nhóm (Admin)
    ├── audit.jsonl                           # Nhật ký kiểm toán mọi thao tác
    ├── members/
    │   └── <telegram_user_id>/
    │       ├── RULES.md                      # Rule riêng từng thành viên
    │       └── MEMORY.md                     # Bộ nhớ riêng từng thành viên
    └── groups/
        └── <chat_id>/
            ├── transcript-YYYY-MM-DD.jsonl   # Log toàn bộ tin nhắn nhóm lắng nghe được
            ├── LONG_TERM_MEMORY.md           # Bộ nhớ dài hạn tự tóm tắt & tự nén tối ưu
            └── archive-YYYYMMDDHHMMSS.md     # Bản sao lưu tự động trước mỗi lần nén
```

## Trang quản trị cục bộ

**[Cấu hình → Model hội thoại](http://127.0.0.1:59009/#config)** cho phép chủ máy đổi model trong trang quản trị chạy cùng bot. Bản chạy riêng bằng `npm run admin` chỉ xem cấu hình.

1. Chọn **Gemini API · Google** nếu dùng khóa Google AI Studio. Chọn **Gemini Proxy** cho proxy hỗ trợ `generateContent` và `x-goog-api-key`. Nếu proxy cung cấp `/chat/completions` và khóa Bearer, chọn **Tương thích OpenAI** kể cả khi model là Gemini.
2. Với proxy, nhập URL gốc của API, thường kết thúc bằng `/v1beta` hoặc `/v1`. Dùng HTTPS cho máy chủ công khai. Nếu proxy chạy trên Windows và bot ở trong Docker Desktop, dùng `host.docker.internal` thay cho `localhost`. Nhập API key trong ô riêng. Chỉ để trống khi trang báo có khóa dùng được cho đúng provider và URL.
3. Bấm **Tải danh sách model** hoặc nhập mã model thủ công. **Kiểm tra kết nối** gửi một yêu cầu văn bản ngắn có thể tính phí. Lần thử này không gửi tin nhắn nhóm hay kiểm tra khả năng đọc ảnh. Bấm **Áp dụng** và xác nhận trong vòng 5 phút. Sửa thông tin sau khi thử cần kiểm tra lại.

Từ lượt mới, dữ liệu dùng để trả lời của tất cả nhóm, chat quản trị và tác vụ AI chạy nền sẽ đến dịch vụ vừa chọn. Lượt chat đang chạy giữ nguyên dịch vụ cũ. Lựa chọn riêng của từng nhóm và model dự phòng tạm ngừng. Dịch vụ tạo ảnh và embedding giữ nguyên. Bấm **Khôi phục mặc định** để xóa các lựa chọn và khóa đã lưu tại đây, dùng lại cấu hình khởi động cùng các tùy chọn của nhóm.

Cấu hình tồn tại qua lần khởi động lại nếu giữ nguyên workspace. Bảo vệ toàn bộ workspace và bản sao lưu vì `.bot/model-settings/` chứa cả bản ghi mã hóa lẫn khóa giải mã cục bộ. Trang quản trị không trả lại API key đã lưu. Xem [kiểm thử cấu hình](specs/044-admin-model-settings/verification.md).

**[Chat kho dữ liệu](http://127.0.0.1:59009/#chat)** chạy cùng bot. Chọn một nhóm hoặc tất cả nhóm được phép, đặt câu hỏi rồi mở **Nguồn tham khảo** và **Phạm vi đã xét** để đối chiếu. Trang chỉ gửi câu hỏi và trích đoạn đã lọc tới mô hình AI được cấu hình. Chat không đăng lên Telegram, không chạy lệnh và không ghi vào bộ nhớ nhóm. Có thể dừng nhận kết quả hoặc tạo hội thoại mới. Hội thoại tạm tách theo phạm vi, không khôi phục sau khi tải lại trang hoặc thay container.

**Tìm ảnh thành viên** trong [Chat kho dữ liệu](http://127.0.0.1:59009/#chat) bằng cách chọn đúng nhóm, bấm **Avatar** rồi nhập tên hoặc @username. Nút gợi ý chỉ điền câu hỏi. Ví dụ, nhập “cho ảnh Tuấn” hoặc “cho mình xem hình Minh Tuấn”. Nếu trùng tên, dùng @username. Luồng này tra hồ sơ theo nhóm và không chuyển ảnh cho mô hình. Telegram có thể giới hạn quyền xem. Khi hỏi ở phạm vi tất cả nhóm, bạn sẽ được hướng dẫn chọn một nhóm.

Trong **Hồ sơ thành viên**, tìm trên trang đang xem theo tên có dấu hoặc không dấu, @username và ID. Nếu chưa đồng bộ tên, trang ưu tiên @username đã biết, sau đó hiển thị nhãn chờ đồng bộ kèm ID. Bấm vào ảnh từ hồ sơ, chat hoặc thư viện để xem ngay trong trang. Dùng **Thử lại** khi ảnh tải lỗi, **Đóng** hoặc Esc để trở về. Khi đổi nhóm, tab hiện tại giữ bản nháp và câu trả lời riêng cho từng phạm vi. Tải lại trang sẽ xóa bản nháp. Xem [Spec 036](specs/036-admin-usability/spec.md).

Trong **Telegram**, gọi bot ở nhóm có bot và hỏi “cho ảnh Tuấn” hoặc trả lời tin nhắn của thành viên bằng “cho xem avatar”. Câu “cho ảnh” đứng riêng không chọn người gửi tin làm chủ ảnh. Bot kiểm tra thành viên, quyền gửi và ảnh hồ sơ. Nếu Bot API chưa có ảnh, chỉ chính thành viên đó mới có thể đồng ý một lần cho phép lấy ảnh qua tài khoản đã kết nối, trong cùng nhóm và chủ đề trong 10 phút. Khởi động lại bot sẽ hủy yêu cầu đang chờ. Ảnh đại diện không xác minh danh tính người trong hình. Xem [Spec 035](specs/035-member-photo-chat/spec.md) và [Spec 037](specs/037-member-photo-requests/spec.md).

Tìm theo từ khóa trên dữ liệu đã lưu, có giới hạn chỉ mục và số tin gần nhất. Tối đa 100 phạm vi. Khi tóm tắt gần đây trong một nhóm, hệ thống xét tối đa 48 tin và chọn tối đa 32 trích đoạn. Tra cứu theo chủ đề và hỏi toàn nhóm dùng tối đa 12 trích đoạn. Bấm nút số nguồn bên cạnh từng ý để xem đúng các tin được dẫn. Media dùng tên tệp, chú thích, ghi chú ảnh và văn bản đã phân tích. Chat không tự tải tệp hoặc phân tích ảnh, video hay âm thanh mới. Xem [kiểm chứng và giới hạn](specs/032-admin-archive-chat/verification.md).

**Docker (khuyến nghị):** console chạy trong service `bot`, truy cập tại `http://127.0.0.1:59009/`. Compose cố định `ADMIN_CONSOLE_ENABLED=true`, `ADMIN_BIND_HOST=0.0.0.0` và `ADMIN_PORT=59009`; không đổi riêng một phía của port mapping vì kiểm tra Host/Origin yêu cầu cùng port.

**Chạy trực tiếp để phát triển:** khi không chạy console Docker cho cùng workspace, chạy `npm run build` rồi `npm run admin` trên host. Mặc định chỉ nghe `127.0.0.1:59009`; có thể đặt `ADMIN_PORT` thành port cố định khác, giá trị `0` bị từ chối. Giữ `ADMIN_BIND_HOST=127.0.0.1` trên host. Nếu port đã bận, tiến trình mới báo lỗi và không mở port thay thế. Chỉ giữ một console cho workspace.

**Quy trình theo mục tiêu** · Trong **Quy trình → Tổng quan & mẫu**, chọn đúng tài khoản và nhóm. Xem bản dữ liệu đã chọn, cách bot đang trả lời, lần quét kho và lần lập chỉ mục. Mở **Hệ thống đang xử lý tin nhắn thế nào?** để phân biệt thu thập nền, tra cứu và chat riêng trong admin.

- **Dữ liệu nhóm** có ba mẫu. Dùng **Làm mới tìm kiếm** khi tin đã lưu mà tìm chưa ra, **Bổ sung lịch sử** khi thiếu tin hoặc media, **Chắt lọc kiến thức** khi cần tổng hợp thảo luận dài. Hai mẫu sau cần kho tài khoản. **Chọn bản để chạy** chỉ chọn phiên bản. Bấm **Chạy ngay** để thực hiện một lượt thủ công cho tài khoản và nhóm đã chọn.
- **Trả lời Telegram** có hai mẫu **Tra lại đường dẫn** và **Đối chiếu quyết định**. Mỗi nhóm chỉ dùng một bản trả lời, kể cả khi có nhiều tài khoản. Tại **Sửa nâng cao**, đặt tên mô tả mục tiêu, chỉnh nguồn tìm, ngưỡng số kết quả, hướng dẫn viết và thông báo khi thiếu dữ liệu. Bot đánh giá câu tra cứu độc lập theo mục tiêu. Ảnh, tin trả lời, tin chuyển tiếp, tóm tắt theo số tin và yêu cầu chưa rõ vẫn theo luồng mặc định.
- **Tạo bản nháp từ mẫu → Chạy thử**. Ví dụ dùng số kết quả giả lập, không đọc tin hay lưu nháp. **Chạy mô phỏng** lưu thay đổi, kiểm tra thứ tự tác vụ dữ liệu hoặc tìm trên kho thật với quy trình trả lời, bỏ qua gọi AI và gửi tin. Hai nút thử AI có thể phát sinh phí và chỉ hiện kết quả trong admin. Cần mô phỏng thành công đúng bản lưu trước khi chọn bản dữ liệu hoặc **Bật trả lời trong nhóm**.
- Trong **Lịch sử & phiên bản**, xem kết quả từng bước, đổi bản hoặc trở lại luồng mặc định. Lượt đang chạy giữ bản cũ. Đổi phiên bản không hoàn tác dữ liệu đã ghi. Worker cần hỗ trợ `group-workflows-v2`. Sau khi cập nhật dịch vụ, có thể sửa các bước được hỗ trợ ngay trên trang quản trị.

[Thiết kế gốc](specs/027-dynamic-workflows/spec.md) · [Quy trình theo mục tiêu](specs/046-guided-workflows/spec.md) · [Kiểm chứng và giới hạn](specs/046-guided-workflows/verification.md)

**Mạng tri thức và phòng thử RAG — Spec 023:** mở **Kho tri thức**, chọn nhóm rồi tìm nội dung, lọc quan hệ, chọn nút để xem diễn giải và bằng chứng; dùng nút phóng to, kéo nền hoặc danh sách nút để điều hướng. Mạng lớn mặc định giảm nhãn; bật **Hiện tên mọi nút** khi cần. Dây liền là quan hệ đã lưu, dây đứt là dẫn nguồn, dây chấm là phân nhóm theo nhãn. Đây là đồ thị dữ liệu thực tế, không phải trọng số mạng nơ ron hoặc chứng nhận model đã học. **Kiểm tra RAG** là màn riêng: nhập câu hỏi để xem nguồn xếp hạng, gói ngữ cảnh và dấu vết từng bước. Lượt thử hiện chỉ truy hồi từ khoá; vector/model/gửi tin/học hỏi chưa chạy được ghi rõ. Archive chắt lọc vẫn nằm ngoài RAG bot. [Thiết kế](specs/023-knowledge-network/spec.md) · [Kết quả kiểm chứng](specs/023-knowledge-network/verification.md).

**Không gian 3D và toàn cảnh nhiều nhóm — Spec 025/026:** Kho tri thức mặc định mở 3D, tự chuyển động nhẹ; chế độ giảm chuyển động của hệ điều hành được tôn trọng. Kéo nền để xoay, Shift + kéo để dịch, kéo từng nút để ghim, cuộn hoặc dùng nút để thu/phóng. Có dừng/chạy và chế độ 2D. Nền 3D không có mặt phẳng lưới hoặc chấm 2D. Góc nhìn và bố cục được nhớ riêng theo nhóm trong trình duyệt, tối đa 50 phạm vi; nút **Xếp lại nút** bỏ ghim. Trong **Phạm vi dữ liệu**, chọn **Tất cả nhóm · Toàn cảnh tri thức** để đọc các nhóm hiện có trong kho. Mạng lấy mẫu luân phiên, tối đa 200 nút/500 cạnh, giữ nhóm nguồn của từng nút và có nút mở riêng nhóm. Bảng nguồn bên dưới hiển thị nhóm có dữ liệu, nhóm trống và lỗi đọc; tổng hợp giao diện không tự tạo liên kết ngữ nghĩa xuyên nhóm. [Thiết kế 3D](specs/025-knowledge-space/spec.md) · [Toàn cảnh nhiều nhóm](specs/026-all-group-knowledge/spec.md) · [Kiểm chứng](specs/025-knowledge-space/verification.md).

Mở trực tiếp địa chỉ trên Chrome, Edge hoặc trình duyệt có Fetch Metadata; server tự cấp cookie phiên khi điều hướng trực tiếp/same-origin. Không cần liên kết bootstrap. Truy cập từ website khác, iframe và API không có phiên vẫn bị chặn. Phiên kỹ thuật được lưu riêng trong `workspace/.bot/maintenance/admin-console-session.json`; không chia sẻ bootstrap token dự phòng. Docker chạy collector/worker và console trên cùng workspace bind mount. Sau khi container khởi động lại, tải lại trang để nhận phiên mới. Auto-start không tạo listener nếu thiếu bộ giao diện.

Trong mạng tri thức, kéo **từng node** để tách cụm, các dây nối sẽ đi theo. Có thể dùng Tab rồi phím mũi tên; giữ Shift để di chuyển xa hơn. **Xếp lại nút** khôi phục bố cục ban đầu; **Đặt lại** chỉ đặt lại góc nhìn/zoom. Vị trí node được giữ khi đổi bộ lọc trong lần xem hiện tại, chưa lưu qua tải lại trang.

Báo cáo khả năng thực tế và kế hoạch: [kiểm chứng pipeline](docs/architecture/2026-12-15-pipeline-functional-audit.md). Phạm vi sửa lỗi: [Spec 015](specs/015-admin-pipeline-repair/spec.md); truy vết, avatar và toàn cảnh: [Spec 016](specs/016-pipeline-observability/spec.md).

**Avatar và đăng ký khuôn mặt:** console chạy cùng bot ưu tiên ảnh chủ quản đã xác nhận, rồi ảnh hồ sơ mà tài khoản Telegram đang kết nối được phép xem, sau đó Bot API. Lượt tải được xếp hàng với tối đa 4 ảnh đồng thời; Telegram có thể vẫn không cung cấp ảnh do quyền riêng tư hoặc ảnh đã bị xóa. Console chạy riêng trên host chỉ dùng Bot API khi chưa có adapter tài khoản. Hồ sơ thành viên và cây xuyên nhóm hiển thị số mẫu/ngày đăng ký khuôn mặt đã lưu; lỗi đọc được phân biệt với chưa đăng ký. Trạng thái này không tạo đăng ký mới, không tự biến dữ liệu khuôn mặt thành avatar và không xác nhận khả năng nhận diện hiện tại. Xem [Spec 029](specs/029-member-avatar-registration/spec.md).

Khi ảnh Telegram chưa có hoặc chưa tải được, giao diện hiển thị **avatar chữ** có màu từ tên thành viên thay cho dấu `?`; nếu chưa có tên thì dùng hai số cuối của ID. Đây là biểu tượng tạo cục bộ, không phải ảnh tải từ Telegram. Tên cập nhật thì chữ đại diện cập nhật theo. Cách hiển thị áp dụng cho hồ sơ, cây xuyên nhóm và người gửi tin nhắn. [Spec 030](specs/030-complete-member-avatars/spec.md) ghi lại kiểm chứng ảnh thật so với avatar chữ trên Telegram Web.

**Tên trong nhóm không có bot:** console chạy cùng bot dùng kết nối tài khoản thu thập để đọc tên/username từ đúng người gửi của tin archive, rồi mới thử Bot API. Thành viên chưa có hồ sơ phân tích vẫn lấy được tên. Tối đa 4 lượt đọc đồng thời; bộ nhớ đệm tách theo tài khoản/nhóm/thành viên và giữ tên đã biết dưới dạng dữ liệu cũ khi lượt đọc mới thất bại. Bộ nhớ đệm này mất khi khởi động lại. Tài khoản được Telegram xác nhận đã xóa hiện nhãn riêng. Console chạy độc lập chưa có adapter tài khoản vẫn dùng Bot API và tên đã lưu. Xem [Spec 031](specs/031-account-member-names/spec.md).

Trong **Hồ sơ thành viên → Xem cây hồ sơ xuyên nhóm**, dùng **Bổ sung hồ sơ ở các nhóm còn thiếu** để xếp hàng phân tích riêng cho từng nhóm đã có tin archive của đúng người gửi. Có thể chọn **Tạo hồ sơ cho nhóm này** trên một nhánh. Hồ sơ đã có được giữ lại; yêu cầu đang chờ/chạy được chống trùng theo tài khoản, nhóm và thành viên. Mỗi lượt dùng tối đa 40 tin và 12.000 ký tự, cần ít nhất 3 tin phù hợp và 100 ký tự. Nhóm thiếu mẫu sẽ báo rõ, không tự tạo thông tin để lấp chỗ trống.

Khi hoàn tất, cây tự cập nhật số tin đã phân tích, chủ đề, nhận xét giao tiếp và trích dẫn nguồn. Mở **Luồng xử lý thực tế** trong biên nhận tác vụ để xem bước đọc nguồn, gọi AI, kiểm tra trích dẫn và lưu kết quả; bước bị bỏ qua được đánh dấu riêng. Hồ sơ archive lưu riêng theo nhóm, không tự nhập vào RAG bot. Phạm vi cây có giới hạn theo dữ liệu đã thu thập, không chứng minh danh sách nhóm tham gia hiện tại. Chi tiết: [Spec 020](specs/020-member-profile-completion/spec.md).

**Trung tâm tác vụ** tại `http://127.0.0.1:59009/#tasks` hiển thị toàn bộ yêu cầu hợp lệ trong giới hạn nhật ký, bộ lọc, hàng chờ và heartbeat. Mở từng tác vụ để xem biên nhận/counter và luồng xử lý đã ghi; tự cập nhật mỗi 5 giây có thể tạm dừng. Biên nhận cũ chưa chứng minh thực thi được đánh dấu cần kiểm chứng, không đưa lại vào hàng chờ. Tổng tệp media chờ tải được tách khỏi số tác vụ. Chính sách xếp lịch hiển thị theo worker thực sự đang chạy. Chi tiết và tình trạng áp dụng bản sửa hàng chờ: [Spec 021](specs/021-task-center/verification.md).

**Truy hồi archive — Spec 024:** với nhóm có kho tài khoản, **Lập chỉ mục RAG** nhập văn bản/caption theo từng lượt tối đa 150 tin; worker giữ checkpoint và tự chạy các lượt tiếp theo. Chạy lại sẽ cập nhật nguồn đã sửa và bỏ qua nguồn không đổi. Tin đến sau lượt quét cần một yêu cầu lập chỉ mục mới. Bảng nhóm hiển thị riêng số **nguồn archive** và số **embedding kho bot**. Phòng thử RAG tìm trong chỉ mục archive và các mục chắt lọc có nguồn hợp lệ, kể cả nhóm không có cơ sở dữ liệu bot; mỗi kết quả có tài khoản, nhóm, ID tin và revision. Truy hồi kiểm tra lại nguồn đã sửa/xoá, bị bảo vệ hoặc từ chối phân tích. Lượt này dùng từ khoá, chưa chạy vector, sinh câu trả lời hay hiểu nội dung tệp media. Chỉ mục riêng tại `.bot/maintenance/archive-rag/<account>/<group>` không tự nhập vào bộ nhớ hội thoại bot. Giới hạn: 32.768 ký tự/tin, 20.000 nguồn và 100 ứng viên mỗi truy vấn, tối đa 100 mục chắt lọc theo giới hạn hiện có; kết quả một phần được ghi rõ. [Thiết kế](specs/024-archive-rag/spec.md).

Cây hồ sơ có **Phân tích tổng hợp xuyên nhóm**: bảng so sánh nguồn hồ sơ, chủ đề, số tin đã thấy và biểu đồ 28 ngày theo UTC+07:00, loại ngày hôm nay. Tin archive và hội thoại bot không cộng thành tổng duy nhất. Màn **Tin nhắn** hiển thị avatar, tên, username và Telegram ID của người gửi; thông tin chưa lấy được có trạng thái dự phòng. Tên/ảnh là metadata hiện tại, không phải ảnh chụp tại thời điểm gửi tin. Chi tiết: [Spec 022](specs/022-member-analysis-overview/verification.md).
