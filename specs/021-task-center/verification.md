# Verification — task center and queue diagnosis

Date: 2026-12-15, Asia/Bangkok. Original verification below describes the staged state. After explicit user authorization, Spec021 was deployed, its alternating scheduler and resumed pull receipts verified, and then superseded by Spec024, which retains these worker fixes. See [the deployment follow-up](../024-archive-rag/verification.md).

## Automated checks

- Build passed after the final scheduler and collector-busy changes; the TypeScript compiler checks strict types during this build.
- Eight admin suites passed, 71 tests. After the collector-busy correction, three affected suites passed, 46 tests (`admin-action-worker`, `account-archive`, `admin-task-monitor`). Accounting for overlap, these runs cover 95 distinct tests across nine files.
- Browser module syntax checks passed for app, inspectors, task center and member analysis.
- The candidate image inherits the existing runtime and copies only four compiled modules: action worker, queue ordering, executor and archive service. All four import successfully in a network-disabled, read-only container without mounting the live workspace or loading credentials.
- No package installation, database migration, group-policy/configuration change, Git commit or full repository suite was performed.

Tests cover totals beyond the old 20-row cap, deduplication, scope enforcement, invalid/stale/future/stopped/error heartbeats, terminal precedence, real counter advancement, legacy timestamp fallback, alternating queue order across restart, deferred retries and collector contention without concurrent source access.

## Live evidence and browser review

- Initially observed 160 recorded requests, 67 waiting and one executing. A real group-analysis receipt subsequently reported six updated profiles.
- Thirteen old terminal receipts lacked `updatedAt`; discarding them created phantom pending entries. The monitor now uses their validated `finishedAt` and marks them terminal/unverified. For compatibility with earlier group views, these appear under failed/review-needed outcomes; this does not mean 13 new execution failures occurred.
- At 22:28:45, the corrected page showed 160 total, 32 waiting, one executing, 99 completed and 28 failed/review-needed (including those 13 legacy entries). Counts are time-sensitive and continue changing.
- Further real pull receipts recorded 100 processed messages/18 saved files, then another pass with 100/11. Pending does not mean every task is hung.
- Chrome review verified pending filtering, combined completed/type/text filtering, pause/manual refresh, and an expanded task with all four trace steps retained after refresh. No browser console errors were returned in the checked view.
- The page explicitly described the old worker's analysis-first policy; it did not present the staged scheduler as live.

## Remaining deployment and limits

Candidate: `cuc-suc-agent-os:spec021`. Prepared operation: `node specs/021-task-center/deploy-runtime.mjs --apply`, only after deployment approval. The script checks the running image/environment, saves queue/checkpoint/database state after stopping writers, retains rollback and recreates the existing bot service. It has been syntax-checked but not executed.

The live worker remains the healthy `spec020` image with zero observed restarts. Group settings and running collection are unchanged. The candidate alternates collection and analysis passes and releases the admin worker when the background collector is busy. It does not preempt an already-running network/model call, estimate completion time, remove terminal failures or guarantee the entire backlog clears immediately. The 16 MiB per-log bound and uninstrumented background-task limitations remain explicit.
