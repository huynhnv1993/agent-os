# Task center with execution evidence

## Context and goal
The owner needs one page answering how many actions exist, which action is executing, what has advanced, and whether the worker is responding. Existing group views show only the most recent 20 requests per group and are unsuitable for global counts.

## Contract
- Add a directly addressable `/#tasks` page, backed by an authenticated read-only `/api/task-monitor` endpoint on the existing fixed port.
- Count each valid permitted request ID once across the complete bounded action log, including old pending requests. Keep terminal history identifiable. Filters and pagination must not change global counters.
- Show total, active, queued/waiting/retrying, completed, failed and unavailable-worker counts. Distinguish liveness from evidence of work; only a fresh compatible heartbeat with the exact active job can mark a nonterminal action active.
- Show heartbeat age, latest receipt age, last observed progress, received time, elapsed time, real message/media counters, trace, retries and job ID. Do not invent completion percentages, ETA or intermediate AI stages.
- Warn when the active action has no new receipt for two minutes; describe this as uncertainty, not a confirmed hang. Terminal receipts override an inconsistent active heartbeat.
- Filter by group, action, phase and text; paginate 50 rows. Active work remains prominent outside filtered history. Auto-refresh every five seconds, with pause/manual refresh, stale-data errors and preserved expanded details.
- Keep collector connectivity and stored media backlog visible as separate signals; do not add media file counts to action counts or claim periodic internal AI work is tracked without receipts.
- Preserve collector, policy, auth, database schema, dependencies and admin port 59009. The follow-up queue complaint adds a bounded scheduler correction described in [queue fairness](queue-fairness.md). Show ordering compatible with the running worker's heartbeat so a staged update is not presented as deployed.

## Acceptance
Deterministic fixtures for exact totals beyond 20 requests, duplicate IDs, stale/stopped/future heartbeats, false running status, terminal precedence, retry ordering, unchanged counters, policy filtering, pagination and escaped UI. Scoped typecheck/build/tests plus real browser review.
