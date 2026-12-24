# 013 — Isolated Telegram account group archive

Status: implemented locally; production activation and live acceptance pending. Date: 2026-12-15.

## Context and goals
The owner requests automatic storage, analysis and isolation of messages/media in groups their Telegram account has joined, even when the bot is absent. Existing filtered/truncated conversation memory is not a raw archive. Follow the existing constitution; this additive feature creates no database migration.

## User stories and requirements
- P1 / FR1: Discover joined basic groups and supergroups through the configured authenticated MTProto account. Bot membership is irrelevant. DMs and broadcast channels are excluded. `DISABLED_GROUP_IDS` wins over every inclusion setting, including the preserved exclusion for “AI khắp mọi nơi”. The existing allowlist remains effective.
- P1 / FR2: Preserve full text, Telegram payload, IDs, topics, replies, timestamps and media descriptors. Store original observations as immutable revisions; retain deletions as scoped tombstones. Include the observer's outgoing messages. Do not infer an unscoped deletion's group.
- P1 / FR3: Keep data under `.bot/account-archive/<account>/<chat>/`; never feed the archive automatically to shared RAG, profile learning, bot replies or external AI. Internal sandbox protections apply.
- P1 / FR4: Backfill history with durable per-group checkpoints, independent catch-up after downtime, deterministic deduplication and bounded sequential work. Advance a cursor only after the page's raw records are durable.
- P1 / FR5: Stream original photo/document/video/audio/voice/sticker files to quarantined binary paths. Preserve original filename as metadata. Persist download jobs separately; oversized/unavailable/failed media stays explicitly pending or blocked. Check disk headroom and byte budgets. No execution of downloaded files.
- P2 / FR6: Automatically derive local per-message text statistics, keywords, links and source references. Every revision receives analysis; group coverage reports distinguish collected records, history progress and media progress. This initial mode does not claim OCR, transcription, video understanding or semantic LLM analysis.
- P1 / NFR1: Opt-in activation; no Telegram sending, package/model installation, external inference or production deployment as part of local implementation.
- P1 / NFR2: Exclusive archive writer lock; fail closed on contention, including shared Docker/host storage. No unsafe PID-based stale lock recovery across PID namespaces. On crash, operator verifies no writer remains before recovering the lock.

## Clarifications and limits
“All” means all records currently exposed to this account by Telegram, processed incrementally within configured budgets. It cannot recover pre-existing deleted messages, hidden history, inaccessible groups or expired media. Edits/deletions missed while offline may be unobservable; historical scans reconcile available records, not absent historical versions. Protected content is recorded as unavailable rather than bypassed. Disabled groups are never accessed by the archive. No retention deletion is enabled.

## Success criteria
SC1: Integration fixtures prove account/chat separation, no legacy RAG writes, full text and immutable revisions, replay/reorder safety and restart recovery.
SC2: Fixtures cover excluded groups, own outgoing events, group-only discovery, safe tombstones, cursor failure, bounded media streaming, retry and missing-file repair.
SC3: Scoped tests, typecheck and build pass. Production activation and real Telegram acceptance remain separate and explicitly reported.
