# Scoped extraction, member tree and bulk controls

## Context and goals
Archive statistics do not perform semantic extraction. The admin extraction action has no executor. Members are stored per group; the group list has no bulk queue controls.

## Behavior
- Owner can enqueue pull, text extraction, profile analysis or embedding backfill across all permitted groups from the group list. Deduplicate active requests and show per-group errors; worker remains serial and quota-bound.
- Extraction reads a bounded page of archived text, uses the configured AI provider without actions, validates exact evidence quotes, and persists derived knowledge separately per account/group. One invocation uses at most one model call and 40 messages/12,000 text characters. It never publishes or admits archive content into bot/global knowledge automatically.
- Persist cursor and revision receipts; retry a completed request without repeating inference. Exclude deleted/protected messages and opted-out users. Results retain source revisions and disappear from reads if source policy/revision changes.
- Owner can inspect and lexically test derived knowledge separately from bot RAG. Show real stage counts and limitations; no claim of image/audio understanding.
- Member tree joins by exact positive Telegram user ID across permitted bot group stores. Validate membership in the origin group and each branch; exclude opt-outs. Show source group, timestamps, available profile and avatar fallback. Read-only; no global persona mutation.

## Acceptance
Real worker dispatch, persisted output, exact quote verification, idempotence, malformed-model failures, policy isolation, bulk deduplication, member ID identity tests, scoped test/build and browser review on fixed port 59009.
