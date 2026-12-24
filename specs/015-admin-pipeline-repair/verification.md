# Verification — 2026-12-15

- `npm run typecheck`: passed.
- `npm run build`: passed.
- `npm test -- tests/admin-action-worker.test.ts tests/admin-console.test.ts tests/account-archive.test.ts tests/account-archive-source.test.ts`: **50/50 passed**, four files.
- JavaScript syntax checks passed for app.js and inspectors.js.
- Candidate Docker image built as `cuc-suc-agent-os:spec015`; no container replacement yet. Config digest: `sha256:691bc2b36632fb16b41f7e4839f6a4ac31d094438d029bd8a2498a021c0296ae`.
- Real existing group data was inspected without mutation: 3/3 lexical queries returned hits, 33 cognitive assets, 19 recorded links, 4 member rows and 3 stored profiles. First media page: 24 pending and 2 unavailable; no saved image on that page. Evidence: [live-data-verification.json](live-data-verification.json).
- Runtime root cause confirmed by Docker stderr: MTProto startup fails on `EEXIST` for the account writer lock. Docker health only establishes bot heartbeat freshness; it does not establish MTProto connectivity.
- Production currently has the group “AI khắp mọi nơi” enabled. The owner explicitly confirmed that this is intentional. No production exclusion policy was modified in this repair.

## Pending operations
The running bot still uses the earlier image. Runtime deployment, stale-lock recovery after confirming no writer exists, and a real post-deployment pull/media acceptance remain pending. The local review console uses the new adapters, but cannot make the old worker execute the new handlers.

## Recovery and rollout to approve
1. Retain the current image as a rollback tag and back up environment/maintenance/checkpoints privately.
2. Stop only the bot with a 180-second grace period. Verify all containers mounting this workspace and host archive/bot processes; stop if any other writer remains.
3. Check the resolved writer.lock path belongs to this account archive. Quarantine the stale lock by rename, retaining its content, after the writer checks.
4. Activate the already-built candidate while preserving current environment and group policy, including the reactivated group. Start exactly one collector.
5. Verify MTProto connected, new lock acquired, worker protocol 2 heartbeat, checkpoint advancement, actual media bytes/hash/preview, scoped RAG/profile actions and post-restart catch-up. Refresh/restart the local admin console using its authenticated launch link.
6. On failure, stop the candidate gracefully, restore the previous image/configuration and retain archived data and operation evidence. Do not discard newly collected data or replay legacy success receipts as proof of processing.

The older completion records are kept for audit and shown as unverified in the new UI; they do not prove that collection actually ran. New pulls remain in progress across bounded passes, deferrals and media sweeps. Reaching visible history does not prove every message that once existed is recoverable.
