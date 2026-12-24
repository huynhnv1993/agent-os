# Feature Specification: Useful summaries in admin chat

## User Scenarios & Testing

P1. A recent-summary request should surface significant changes and unresolved issues even when the last dozen messages are chatter. P2. A reader can inspect relevant excerpts without reading lists of source identifiers.

## Requirements

FR-001. For a generic recent summary of one archive, consider up to 48 recent rows, skip empty media and low-information reactions, retain up to 32 distinct excerpts with times and reply context where available. Keep topic search and multi-group budgets separate.

FR-002. Order events by time within each group. Describe outcomes, distinguish correlation from cause and preserve uncertainty where it matters. Prefer a few concise topic-led points over narration and generic caveats. No inferred assignee or deadline.

FR-003. Consecutive validated reference IDs open the matching evidence from that turn. Preserve all sources and coverage for inspection.

NFR-001. Keep owner checks, revocation, sanitization, context limits and read-only generation without publication. No changes to persistence or model selection.

## Success Criteria

SC-001. A decision followed by reactions survives, while deleted or opted-out messages do not reach the model. SC-002. Chrome verifies grouped citations, escaping and stable disclosure state. SC-003. Compare against the reported style using a synthetic case, then check runtime only after rollout approval.
