# ADR-001: Read-Only MTProto Observer & Anti-Loop Circuit Breaker for Bot-to-Bot Awareness

## Status
Accepted & Implemented

## Context
- **Problem**: Telegram Bot API intentionally drops all group messages authored by other bots (`from.is_bot = true`) on Telegram servers before delivering `getUpdates`. As a result, `@cuc_suc_local_bot` ("Cục Súc") cannot observe messages sent by `@dndvn_bot` ("Nở") in the same group.
- **Constraints**:
  - Local Windows PC execution (Node.js / TypeScript).
  - No access to modify `@dndvn_bot` source code.
  - Must maintain 100% Vietnamese UTF-8 accuracy, support multiple groups cleanly in background, and strictly prevent infinite bot-to-bot reply loops.
  - Must not violate Telegram anti-spam rules or risk account restriction.

## Decision
Adopt a **Split-Responsibility Observer-Bridge Architecture**:
1. **Read-Only MTProto Observer (`telegram` / GramJS)**:
   - Uses Telegram's official Client API (`MTProto`) authenticated with a dedicated user account (`TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_SESSION_STRING` via local one-time `npm run auth:observer`).
   - Enforces **100% read-only** behavior in code (zero outbound message methods invoked from MTProto client).
   - Listens strictly for messages from whitelisted external bot usernames (`WATCHED_BOT_USERNAMES`, e.g. `dndvn_bot`) in allowed groups, normalizes MTProto peer IDs to Bot API `chatId` (`-100...` / `-...`), and forwards structured events locally to the bot runtime.
2. **Anti-Loop Circuit Breaker (`BotBridgeGuard`)**:
   - Whitelist filter (only configured bot usernames; never processes `@cuc_suc_local_bot` itself).
   - LRU `message_id` deduplication cache.
   - Configurable mode: `observe_only` (memory/context only) or `reply_with_cap` (reply when addressed via wake name/group alias).
   - Hard cap `MAX_CONSECUTIVE_BOT_REPLIES` (default `2`): after 2 consecutive replies to external bots in a group, auto-mutes bot-triggered replies until a **human member** posts a new message in that group.
   - Dedicated `BOT_TO_BOT_COOLDOWN_SECONDS` (default `15s`).
3. **Human Reply Context Extraction**:
   - Independently extracts `ctx.msg.reply_to_message` text/caption + sender label when any human replies to a message (including Nở's messages) so Cục Súc immediately gains reply awareness even when MTProto observer is disabled.

## Rationale
- Compared to **Screen Capture + OCR** (fragile window focus, Vietnamese diacritic OCR errors, duplicate scroll reads, high CPU) and **Playwright Telegram Web DOM** (~400MB RAM, brittle selectors, single active tab), MTProto Client API delivers exact UTF-8 payloads, `message_id`, and `reply_to` metadata in ~200ms at ~30MB RAM across all groups simultaneously.
- Keeping all replies routed through the official Bot API (`@cuc_suc_local_bot`) keeps the observer account strictly read-only and minimizes Telegram account risk.

## Trade-offs Accepted
- Requires user to obtain free `API_ID` & `API_HASH` from https://my.telegram.org and run one-time local login (`npm run auth:observer`) with a Telegram account (ideally a secondary account).
- Adds one npm dependency (`telegram`).

## Consequences
- **Positive**: Cục Súc accurately hears Nở in real time, records Nở's context into group history & `LONG_TERM_MEMORY.md`, and can banter back safely with guaranteed loop termination.
- **Negative**: Additional configuration step for MTProto credentials; must keep `TELEGRAM_SESSION_STRING` strictly confidential in gitignored `.env`.
- **Mitigation**: Feature is cleanly opt-in via `MTPROTO_ENABLED=true|false` (bot runs normally without it); `reply_to_message` extraction works immediately with zero extra config; `.env` remains gitignored.
