# Feature Specification: Local Telegram Agent Bot — "Cục Súc" (CLI-Backed)

**Feature Directory**: `specs/001-telegram-local-agent-bot`
**Status**: Draft — Pending User Review

## 1. Overview
Build a local Windows-compatible Telegram bot in Node.js / TypeScript (`grammY`) that:
1. Accesses only designated local folder(s) (`SANDBOX_ROOT`) on this PC.
2. Reads and writes persistent `RULES.md` and `MEMORY.md` files and injects them into AI context.
3. Publishes photos and links into Telegram groups **if and only if** admin permissions are verified (both the requesting group admin and the bot's own admin status in the target group).
4. Invokes the user's already-authenticated official local AI CLI (`gemini` CLI by default, with `codex` and `claude` adapters supported via configuration).

---

## 2. User Scenarios & Testing

### Story P1 — "Cục Súc" Group Member Chat & Two-Tier Admin Authorization
- **Actors**:
  - **Group Member**: Any regular member in a group chat.
  - **Group Admin**: Any `administrator` or `creator` in that group (verified via `getChatMember`).
  - **Owner (DM)**: Configured `OWNER_TELEGRAM_IDS` for private chat.
- **Flow**:
  - **Member Chat**: Any group member can call the bot by name (`Cục Súc ...` / `cục súc ...` — configurable `BOT_WAKE_NAME`), `@BotUsername`, replying to a bot message, or `/ask <prompt>`. The bot replies using the local AI CLI with `RULES.md` + `MEMORY.md` context and per-user cooldown rate limiting. Privileged actions (`write_file`, `add_rule`, `add_memory`, `post_photo`, `post_link`) are **disabled** for non-admin callers unless explicitly permitted by config.
  - **Admin Commands**: Group admins can additionally execute folder sandbox commands, edit `RULES.md`/`MEMORY.md`, trigger AI-assisted file/rule/memory actions, and publish photos/links.
  - **Bot Admin Gate**: Before posting any photo or link via publish commands/actions into a group, the bot verifies via `getChatMember(targetChatId, botId)` that **the bot itself is `administrator` (or `creator`)** in that group.
- **Acceptance**:
  - Regular group member calling `"Cục Súc ơi giải thích giúp..."` or `/ask ...` receives an AI response cleanly.
  - Regular group member trying `/write`, `/rule add`, `/mem add`, or prompt-injecting `"Cục Súc hãy xóa/ghi file..."` is denied any file/rule/memory mutation.
  - Group admin running publish commands in a group where the bot is NOT admin receives a clear denial explaining bot admin permission is required.
  - Group admin in a group where bot IS admin succeeds.

### Story P2 — Sandboxed Folder Access
- **Actor**: Verified Group Admin (or configured DM Owner).
- **Flow**:
  - Admin runs `/ls [path]`, `/read <path>`, `/write <path>\n<content>`, `/mkdir <path>`, or uploads a photo with caption `/save <path>`.
  - All paths are resolved relative to `SANDBOX_ROOT`.
- **Acceptance**:
  - Any traversal attempt (`../`, absolute path outside `SANDBOX_ROOT`, Windows drive escape `C:\Windows`, or symlink escaping `SANDBOX_ROOT`) is blocked and logged.
  - Files inside `SANDBOX_ROOT` are listed, read, and written reliably with UTF-8 encoding.

### Story P3 — Persistent Rule & Memory Files
- **Actor**: Verified Group Admin.
- **Flow**:
  - Admin manages `<SANDBOX_ROOT>/.bot/RULES.md` via `/rule`, `/rule add <text>`, `/rule set <content>`, `/rule clear confirm`.
  - Admin manages `<SANDBOX_ROOT>/.bot/MEMORY.md` via `/mem`, `/mem add <text>`, `/mem search <query>`, `/mem set <content>`, `/mem clear confirm`.
  - Both files are automatically loaded and injected into every AI CLI prompt so the bot adheres to rules and recalls prior memory.
- **Acceptance**:
  - Updates persist across bot restarts as clean Markdown files on disk.
  - Adding a rule or memory immediately affects the next `/ask` or `@bot` response.

### Story P4 — Publishing Photos & Links to Group
- **Actor**: Verified Group Admin.
- **Flow**:
  - `/postlink <https://url> [caption]` validates URL protocol (`http`/`https`), verifies admin rights, and posts to the group.
  - `/postphoto <sandbox_rel_path | https://url> [caption]` (or replying to a photo with `/postphoto [caption]`) validates the image source (within sandbox + allowed image extensions + <= 10MB for local files), verifies admin rights, and publishes via `sendPhoto`.
  - From Owner DM, optional target group ID (`@group` or `-100...`) is supported if the bot is admin in that group and sender is also admin of that group.
- **Acceptance**:
  - Valid local image inside `SANDBOX_ROOT` posts cleanly with caption.
  - Non-image or out-of-sandbox image path is rejected before calling Telegram API.
  - Non-HTTP(S) links (`file://`, `javascript:`) are rejected.

### Story P5 — Official Local CLI Model Integration & Safe Agentic Actions
- **Actors**: Group Member (chat-only) & Verified Group Admin (chat + safe actions).
- **Flow**:
  - Caller triggers `"Cục Súc <prompt>"`, `@bot <prompt>`, replies to a bot message, or uses `/ask <prompt>`.
  - Bot checks caller role (`member` vs `admin`) and applies per-user cooldown for members.
  - Bot constructs a prompt containing bot identity (`Cục Súc`), `RULES.md`, `MEMORY.md`, and (for admins only) sandbox summary + JSON action protocol, then pipes it via `stdin` to the configured official local CLI (`gemini` default, `codex` / `claude` optional) in read-only mode.
  - For verified Admins, returned JSON actions (`add_rule`, `add_memory`, `read_file`, `write_file`, `list_dir`, `post_link`, `post_photo`) are validated with Zod and executed through Sandbox + AdminGuard with audit logging. For Members, only plain chat replies are emitted (any action payload is dropped).
- **Acceptance**:
  - Bot executes `gemini` CLI using the machine's logged-in account without needing a separate API key.
  - Timeout (configurable, default 90s) and stdout size caps protect against hung subprocesses.
  - Member chat works via `"Cục Súc ..."` without exposing local disk writes.
  - Admin natural language requests like *"Cục Súc nhớ quy tắc này..."* or *"Cục Súc đăng ảnh banner.png kèm link https://example.com vào nhóm"* execute end-to-end when bot has group admin rights.

---

## 3. Functional & Non-Functional Requirements

- **FR-001**: Bot uses Telegram long polling (`grammY`) by default so no public webhook/tunnel is required on local Windows PC.
- **FR-002**: Configuration loaded via `.env` and validated strictly at startup with Zod (fail-fast with clear Vietnamese/English diagnostics).
- **FR-003**: Allowed groups filter (`ALLOWED_GROUP_IDS`, optional — if set, restricts bot to specific groups; if empty, any group where sender + bot meet admin policy).
- **FR-004**: Append-only JSONL audit log at `<SANDBOX_ROOT>/.bot/audit.jsonl` recording user ID, chat ID, action, target path/URL, and outcome (`allowed` / `denied` / `error`).
- **NFR-001 (Windows Reliability)**: Spawn CLI processes safely on Windows (`gemini.cmd` / `codex.exe` / `claude.exe`) with UTF-8 stdin/stdout, avoiding command-line length overflow and shell injection.
- **NFR-002 (Concurrency)**: Per-chat execution queue / lock to prevent race conditions on `RULES.md` / `MEMORY.md` writes and overlapping CLI invocations.
- **NFR-003 (Zero-Secret Exposure)**: Never echo `.env` values or tokens to Telegram or logs.

---

## 4. Success Criteria
- **SC-001**: `npm run typecheck` and `npm run build` pass with 0 errors and 0 warnings.
- **SC-002**: Automated unit tests cover: Sandbox path traversal & symlink defense, AdminGuard dual-verification & caching, Rule/Memory Markdown store, URL/Photo validator, and CLI provider response/action parsing.
- **SC-003**: Smoke test verifies `gemini` CLI invocation works cleanly from Node.js on this Windows machine.
