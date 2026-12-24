# Implementation plan

## Architecture
Use the existing GramJS connection, with a focused archive source adapter subscribing to new/edit/delete events separately from the bot bridge. A storage module owns account/group paths, immutable versions, current views, tombstones, media jobs and local analysis. A service coordinates discovery, history/catch-up and bounded media repair. Configuration defaults off; main bot can opt in, or the headless runner can run `--archive` without legacy transcript/RAG ingestion.

## Loop contract
- Trigger: startup then one sequential cycle every configured interval (default 60 seconds); live events use a bounded serial queue.
- Inputs: authenticated account's joined groups, explicit allow/deny policy, Telegram-visible messages, durable group checkpoints and media jobs.
- Allowed actions: read Telegram; write isolated archive and local derived statistics. No sends, joins, deletes, downloads of dependencies or external inference.
- Cadence/budget: default 100 messages/page, two pages/group/cycle, rotating groups with a per-cycle group cap; 120-second soft work budget checked between operations, media file/byte/count caps and disk reserve. In-flight RPC/transfers can exceed the soft time budget. Flood waits defer the next cycle; no tight retry loop.
- State: per-group history/catch-up cursor and alternating phase, persisted media jobs, account loop status, content-free run summaries in `runs/`, independent deletion tombstones.
- Verifier: scoped integration tests, typecheck/build, then owner-approved production activation and bounded live acceptance.
- Stop conditions: shutdown, invalid authorization, lock contention; disk pressure halts writes/downloads and exposes status. Network failures keep cursors and retry later.
- Human gates: deployment/config activation; external AI analysis; retention deletion; stale writer lock recovery.
- Rollback: disable archive setting and restart the selected runner; retain archive files. Do not alter bot group disable policy.

## Trade-offs
Additive JSON files avoid production DB migrations and keep provenance reviewable. Disk/file count will grow and may eventually justify a separately approved indexed database. Binary extensions prevent filenames from becoming executable paths. Local analysis is deterministic and private but lacks semantic/media understanding. No claims of exactly-once Telegram delivery: idempotent storage and periodic repair compensate where Telegram exposes data.

## Deferred
External semantic AI, OCR/transcription, encryption-at-rest key management, retention/erasure, cross-account fusion, broadcast channels/DMs, full historical edit reconstruction and a browsing UI.
