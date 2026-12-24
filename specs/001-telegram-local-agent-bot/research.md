# Technical Research — Local Telegram Agent Bot

## 1. Local Environment Audit (2026-12-09)
- **OS**: Windows (PowerShell 5.1)
- **Node.js**: `v24.22.3` (`C:\Program Files\nodejs\node.exe`) — native ESM, `node:test`, `fetch`, `AbortSignal.timeout`.
- **npm**: `11.19.1`
- **Installed Official AI CLIs**:
  1. `gemini` `0.58.0` (`C:\Users\<YourUser>\AppData\Roaming\npm\gemini.ps1` / `gemini.cmd`)
     - Non-interactive mode: `gemini -p "" --approval-mode plan -o json` (reads prompt from `stdin` when piped; `-p ""` forces headless mode; `--approval-mode plan` ensures CLI stays read-only and cannot modify arbitrary files outside our sandbox).
     - Optional model override: `-m <model>` (if `AI_CLI_MODEL` is configured; otherwise uses CLI account default).
  2. `codex` `0.153.4` (`C:\Users\<YourUser>\AppData\Local\Programs\OpenAI\Codex\bin\codex.exe`)
     - Non-interactive mode: `codex exec --skip-git-repo-check --sandbox read-only -` (reads prompt from `stdin`).
  3. `claude` (`C:\Users\<YourUser>\.local\bin\claude.exe`)
     - Non-interactive mode: `claude -p - --output-format text`.

## 2. Windows Subprocess Pitfalls & Mitigations
- **Pitfall**: On Windows, `gemini` installed via npm is a `.cmd`/`.ps1` wrapper. Calling `spawn("gemini", ...)` with `shell: false` throws `ENOENT` unless resolved to `.cmd` (via `comspec` or direct `node <cli-entry.js>`) or invoked cleanly.
- **Best Practice**:
  - Resolve the underlying JS entrypoint of npm-installed `gemini` (or invoke `cmd.exe /d /s /c` only with static flags and **ZERO** user input in argv — all dynamic prompt content is strictly sent via `stdin`!).
  - Because `argv` contains only hardcoded static flags (e.g., `["-p", "", "--approval-mode", "plan", "-o", "json"]` and optional validated `^[a-zA-Z0-9._-]+$` model name) and the user prompt is piped via `child.stdin.end(prompt, "utf8")`, command injection via prompt text is structurally impossible AND Windows 8191-char command line limits are bypassed.

## 3. Telegram Bot Library Selection
- **`grammY`** (`grammy`):
  - Modern TypeScript-first Telegram Bot framework, native `InputFile` support for local photos, clean middleware pipeline, built-in error boundary (`bot.catch`), graceful shutdown (`bot.stop()`).
  - Admin verification via `ctx.api.getChatMember(chatId, userId)` and `ctx.api.getChatMember(chatId, ctx.me.id)`.
  - Note on Telegram Privacy Mode: To receive non-command group messages or replies reliably, BotFather privacy mode should be disabled OR users invoke via `/commands`, `@BotUsername` mentions, or replies to the bot (all of which work even with Privacy Mode enabled!). Documented in `README.md`.

## 4. Security Architecture: Bot-Owned Side Effects
- Instead of giving the AI CLI write access to the OS (`--yolo`), the AI CLI operates strictly as a reasoning engine (`read-only` / `plan`).
- When the user asks the bot in natural language to save a rule, update memory, read/write a sandbox file, or publish a photo/link to the group:
  - Prompt instructs the CLI to output a strict JSON envelope:
    ```json
    {
      "reply": "Human response in Vietnamese",
      "actions": [
        { "type": "add_rule", "content": "..." },
        { "type": "add_memory", "content": "..." },
        { "type": "write_file", "path": "notes.md", "content": "..." },
        { "type": "post_link", "url": "https://...", "caption": "..." },
        { "type": "post_photo", "source": "images/banner.png", "caption": "..." }
      ]
    }
    ```
  - Our TypeScript `ActionExecutor` validates the JSON with Zod, checks `SandboxService` and `AdminGuard`, executes allowed actions (capped to max 5 actions per turn), logs to `audit.jsonl`, and sends the combined result back to Telegram.
  - If the CLI returns plain text instead of JSON, the bot gracefully falls back to replying with the plain text.
