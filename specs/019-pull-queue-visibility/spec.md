# Pull queue: current activity and historical failures

## Context
The new 33-group pull is progressing serially, while five earlier failures are mixed into the same progress view. Running persisted work does not necessarily mean the worker is executing that job now.

## Contract
- Derive active execution from the fresh worker heartbeat and exact activeJob ID.
- Distinguish queued, waiting for next pass, deferred retry, unavailable worker and terminal outcomes. Preserve persisted status and failure details.
- Show last update and cumulative message/media counts from real receipts, not estimates.
- Separate older terminal jobs from current work per group/action. Never hide older nonterminal work or relabel failures as success.
- Keep prior failures available in an expandable history. Bound history to the existing 20 jobs per group.
- Change the admin read model and UI only; do not restart the collector, retry duplicate work or modify quotas.

## Confirmed collector defect and revised scope
While observing the current batch, two jobs failed at exclusive catch-up bounds `offsetId = minId + 1`. GramJS 2.26.21 reproduces `Request not set yet` locally without network access for both checkpoint pairs. Add a narrow empty-interval return in the archive adapter after its group policy check. Keep nonempty and unbounded ranges unchanged. Gracefully interrupted work should retain nonterminal status for restart, not become a false terminal failure. Deploy the tested adapter/worker and retry only failed jobs, preserving checkpoints and all policy/environment values. This supersedes the earlier admin-only rollout scope; collection quotas stay unchanged.
