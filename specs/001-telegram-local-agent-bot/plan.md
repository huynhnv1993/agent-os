# Implementation Plan: Local Telegram Agent Bot ("Cục Súc")

## 1. Summary
Implement a TypeScript Telegram bot (`grammY`) running locally on Windows with strict folder sandboxing, persistent Markdown `RULES.md` & `MEMORY.md`, dual-verified Telegram group admin gating for commands and media/link publishing, and pluggable official local AI CLI inference (`gemini` default, `codex`/`claude` optional).

## 2. Technical Context
- **Runtime**: Node.js `v24.22.3` (ESM, `"type": "module"`)
- **Language**: TypeScript 5.x (`strict: true`, `noUncheckedIndexedAccess: true`)
- **Core Dependencies**:
  - `grammy`: Telegram Bot API framework
  - `zod`: Runtime validation for `.env` config & AI structured action envelopes
  - `dotenv`: Load local `.env` secrets
- **Dev Dependencies**:
  - `typescript`, `tsx`, `@types/node`, `vitest` (or built-in `node:test` + `tsx` — using `vitest` gives crisp TS testing with zero config)
- **AI Backend**: Official local CLI subprocess (`gemini` default; `codex` / `claude` selectable via `AI_CLI_PROVIDER`).

## 3. Constitution Check
| Principle | Enforcement in Design | Status |
|---|---|---|
| 1. Sanctioned Auth Only | Uses official `gemini`/`codex`/`claude` CLI subprocesses only | PASS |
| 2. Strict Folder Sandbox | `SandboxFs` canonicalizes paths, checks `path.relative` + `fs.realpath` against `SANDBOX_ROOT` | PASS |
| 3. Dual Admin Gate | `AdminGuard` checks sender admin (`getChatMember`) AND bot admin before publishing | PASS |
| 4. Prompt Injection Defense | CLI runs in read-only/plan mode; all mutations pass through Zod + `SandboxFs` + `AdminGuard` | PASS |
| 5. Typed & Verified TS | Strict `tsconfig.json`, `typecheck`, `build`, unit test suite | PASS |
| 6. Operational Safety | `.env` gitignored, `.env.example` template, JSONL audit log | PASS |

## 4. Project Structure
```text
nifty-rutherford/
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
├── README.md
├── src/
│   ├── index.ts                      # Entrypoint, graceful shutdown, startup checks
│   ├── config/
│   │   └── env.ts                    # Zod-validated configuration
│   ├── security/
│   │   ├── sandbox-fs.ts             # Allowlisted folder ops + traversal/symlink guard
│   │   ├── admin-guard.ts            # Telegram sender & bot admin checks + TTL cache
│   │   └── audit-logger.ts           # Append-only JSONL audit trail
│   ├── storage/
│   │   └── knowledge-store.ts        # RULES.md & MEMORY.md persistence + search + mutex
│   ├── ai/
│   │   ├── cli-provider.ts           # Interface + Gemini / Codex / Claude adapters (stdin)
│   │   ├── prompt-builder.ts         # Combines rules, memory, folder listing, user request
│   │   └── action-schema.ts          # Zod schema + safe JSON envelope parser
│   └── telegram/
│       ├── bot.ts                    # grammY bot factory & middleware wiring
│       ├── publisher.ts              # Safe link & photo publishing (URL/file checks + admin gate)
│       ├── action-executor.ts        # Executes Zod-validated AI actions through security gates
│       └── commands.ts               # Slash commands & natural mention/reply handlers
└── tests/
    ├── sandbox-fs.test.ts            # Path escape, symlink, read/write/list tests
    ├── admin-guard.test.ts           # Sender/bot admin & cache fail-closed tests
    ├── knowledge-store.test.ts       # RULES.md & MEMORY.md CRUD/search tests
    ├── action-schema.test.ts         # AI JSON extraction & validation tests
    └── publisher.test.ts             # URL & photo validation + bot admin enforcement tests
```

## 5. Command & UX Contract
| Command | Access | Description |
|---|---|---|
| `/start`, `/help`, `/status` | Group Member / Admin / Owner DM | Show bot intro ("Cục Súc"), status (sensitive paths masked for non-admin) |
| `"Cục Súc ..."`, `@bot ...`, Reply, `/ask <prompt>` | **All Group Members** (chat-only + cooldown) & **Admins** (chat + actions) | Query local AI CLI using `RULES.md` + `MEMORY.md` |
| `/ls [dir]` | Group Admin / Owner DM | List files/subfolders in `SANDBOX_ROOT` |
| `/read <path>` | Group Admin / Owner DM | Read a text file from `SANDBOX_ROOT` |
| `/write <path>\n<text>` | Group Admin / Owner DM | Write/update a file in `SANDBOX_ROOT` |
| `/mkdir <path>` | Group Admin / Owner DM | Create a directory in `SANDBOX_ROOT` |
| `/save <path>` (with photo) | Group Admin / Owner DM | Download Telegram photo into `SANDBOX_ROOT` |
| `/rule [add\|set\|clear]` | Group Admin / Owner DM | View or modify `.bot/RULES.md` |
| `/mem [add\|search\|set\|clear]` | Group Admin / Owner DM | View, search, or modify `.bot/MEMORY.md` |
| `/postlink [chatId] <url> [caption]` | Group Admin + Bot Admin | Verify bot admin rights & post validated link to group |
| `/postphoto [chatId] <path\|url> [caption]` | Group Admin + Bot Admin | Verify bot admin rights & post local sandbox image / URL / replied photo |

## 6. Verification Plan
1. `npm run typecheck` (`tsc --noEmit`) — 0 errors.
2. `npm run build` (`tsc`) — compiles cleanly to `dist/`.
3. `npm test` — all unit tests pass (Sandbox escape prevention, AdminGuard dual check, KnowledgeStore persistence, ActionSchema parsing, Publisher validation).
4. Optional CLI smoke test (`npm run test:cli`) verifying non-interactive `gemini` CLI output parsing on this machine.
