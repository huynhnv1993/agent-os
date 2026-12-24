# Tasks: Local Telegram Agent Bot ("Cục Súc")

## Phase 1: Setup
- [x] T001 Initialize `package.json`, `tsconfig.json`, `.gitignore`, and `.env.example`
- [x] T002 Install dependencies (`grammy`, `zod`, `dotenv`) and dev dependencies (`typescript`, `tsx`, `@types/node`, `vitest`)

## Phase 2: Foundational Core & Security Gates
- [x] T003 [P] Implement Zod-validated environment configuration in `src/config/env.ts`
- [x] T004 [P] Implement canonicalized `SandboxFs` with traversal, symlink & `.bot/` internal-file protection in `src/security/sandbox-fs.ts`
- [x] T005 [P] Implement `AuditLogger` (append-only JSONL) in `src/security/audit-logger.ts`
- [x] T006 Implement `AdminGuard` (group member/admin RBAC + bot admin publish gate for link/photo/video/file) in `src/security/admin-guard.ts`
- [x] T007 Implement `KnowledgeStore` (group `RULES.md`/`MEMORY.md`, per-member isolated `RULES.md`/`MEMORY.md`, and `LONG_TERM_MEMORY.md` with archive compaction) in `src/storage/knowledge-store.ts`
- [x] T007b Implement `GroupMemoryObserver` (always-on passive listener, daily JSONL transcript, auto-summary & self-compaction) in `src/storage/group-observer.ts`

## Phase 3: AI CLI Provider & Structured Actions
- [x] T008 [P] Implement `action-schema.ts` (Zod action envelope for global, per-member, sandbox, and media publishing actions) in `src/ai/action-schema.ts`
- [x] T009 [P] Implement `prompt-builder.ts` (injects Group Rules/Memory, Auto-Summarized Long-Term Memory, Member Rules/Memory, and role-scoped action protocol) in `src/ai/prompt-builder.ts`
- [x] T010 Implement `cli-provider.ts` (Windows-safe stdin adapters for `gemini`, `codex`, `claude` with balanced JSON stdout extraction and timeout tree kill) in `src/ai/cli-provider.ts`

## Phase 4: Telegram Bot, Publisher & Command Handlers
- [x] T011 Implement `publisher.ts` (validated `publishLink`, `publishPhoto`, `publishVideo`, `publishFile` with Bot Admin gate) in `src/telegram/publisher.ts`
- [x] T012 Implement `action-executor.ts` (role-enforced execution + audit logging) in `src/telegram/action-executor.ts`
- [x] T013 Implement `commands.ts` (passive group observer middleware, `"Cục Súc"` wake triggers, `/myrule`, `/mymem`, `/postlink`, `/postphoto`, `/postvideo`, `/postfile`, `/groupmem`, `/summarize`, and Admin sandbox/rule/memory commands) in `src/telegram/commands.ts`
- [x] T014 Wire `bot.ts` and `src/index.ts` (startup validation, periodic summary timer, graceful shutdown)

## Phase 5: Automated Tests, Verification & Documentation
- [x] T015 [P] Write 7 unit test suites (24 tests) covering Sandbox, AdminGuard, KnowledgeStore, GroupMemoryObserver, ActionSchema, ActionExecutor RBAC, and GroupPublisher
- [x] T016 Write Vietnamese setup & operations guide in `README.md`
- [x] T017 Run verification gates: `npm run typecheck` (0 errors), `npm run build` (0 errors), `npm test` (24/24 passed), and live `npm run test:cli` (`gemini` CLI OK)
