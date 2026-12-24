# Project Constitution — Nifty Rutherford (Local Telegram Agent Bot)

## Core Principles

1. **Sanctioned Auth Only**: AI model inference MAY use official user-authenticated local CLIs or APIs/bridges explicitly configured by the project owner with legitimate authentication. Never scrape, bypass, or extract undocumented IDE tokens. Models MUST NOT select endpoints or grant execution privileges. An existing adapter is not evidence of approved credential provenance; verify that provenance before release.
2. **Strict Folder Sandbox**: Every filesystem operation (list, read, write, edit, photo read) MUST resolve canonical paths (`fs.realpath` / `path.resolve`) and verify containment inside the configured `SANDBOX_ROOT` allowlist. Symlink escapes, `..` traversal, and writes outside `SANDBOX_ROOT` are strictly forbidden.
3. **Two-Tier Group RBAC & Bot Admin Gate**:
   - **Member Tier (Chat)**: Any member in an allowed Telegram group MAY interact with bot **"Cục Súc"** (via wake phrase `Cục Súc`, `@mention`, reply to bot, or `/ask`) for AI Q&A and conversation (rate-limited per user/chat, **no** filesystem writes or rule/memory mutations).
   - **Admin Tier (Privileged Operations)**: Filesystem access (`/ls`, `/read`, `/write`, `/mkdir`, `/save`), rule/memory mutations (`/rule`, `/mem`), and AI-triggered privileged actions MUST verify that the **sender** holds `administrator` or `creator` status in that group via live Telegram Bot API (`getChatMember`) with short TTL cache and fail-closed default.
   - **Bot Admin Gate (Publishing)**: Every outbound publish action (photo, link, post into a group) MUST verify that the **bot itself** holds `administrator` (or `creator`) status in the target group before posting.
   - Private DM commands are restricted to explicitly configured `OWNER_TELEGRAM_IDS` (fail-closed if empty).
4. **Defense Against Prompt Injection**: Every inference provider MUST execute in non-destructive / read-only mode (no arbitrary shell or arbitrary disk write). All file mutations (`rules`, `memory`, workspace files) and Telegram posts MUST go through validated, structured bot commands or schema-validated action envelopes with explicit audit logging. Provider choice does not bypass executor authorization, sandbox, publishing or consent gates.
5. **Typed, Async-First, Zero-Warning TypeScript**:
   - Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`), Zod runtime validation for config and structured outputs, grammY for Telegram Bot API.
   - Clean layering: `config/` -> `security/` -> `storage/` -> `ai/` -> `telegram/` -> `index.ts`.
   - Mandatory verification: `npm run typecheck`, `npm run build`, and automated unit tests (`node --test` / Vitest) covering path sandbox, admin guard, rule/memory persistence, and CLI adapter parsing.
6. **Operational Safety**: Secrets (`TELEGRAM_BOT_TOKEN`) live strictly in `.env` (gitignored), never hardcoded or logged. Every privileged action writes an append-only audit entry.
