# 016 — Explain and verify the knowledge pipeline

## Context
The owner needs evidence that collection, analysis, extraction, automatic jobs and retrieval actually execute, plus an understandable overview, stored relationship graph and real member avatars. A diagram or an old success receipt alone is insufficient.

## Acceptance
1. A group-scoped diagnostic view reads current runtime, archive, worker, RAG, knowledge and member evidence. Each check has a measured outcome and timestamp. Availability and stored records do not imply a fresh end-to-end run.
2. RAG tests expose executed lexical source searches, candidate counts, ranking and duration. Missing sources/errors and the two-token threshold are visible. Vector/model/answer/publication steps are explicitly skipped when the inspector does not execute them.
3. The knowledge view summarizes stored domains and lifecycle levels with existing relationship edges; it does not infer social relationships or draw fabricated edges.
4. Member avatars use authorized Telegram profile-photo reads for visible, non-opted-out members only. Use bounded in-memory caching, timeouts and validated image responses; never expose tokens or remote credential URLs. Missing/private avatars have an explicit fallback.
5. Tests exercise data scopes, diagnostic failures, tracing without writes and avatar limits. Review desktop/mobile behavior in a real browser.
6. Use one fixed admin port (59009 by default), reject port 0 and fail explicitly on conflict. The canonical launcher and embedded startup share port validation; review entry points must not open a separate port.
7. Owner explicitly requested direct access from any local browser. A direct/same-origin top-level browser navigation to the fixed loopback URL establishes the owner session without a private launch link. Foreign hosts/origins, cross-site navigations and subresources must not establish sessions; write endpoints retain same-origin enforcement.

## Boundaries
No dependency installation, DB schema change, automatic archive admission, provider inference, Telegram messages, group-policy change or production rollout in the diagnostic view. AI khắp mọi nơi remains enabled. Full generation/publishing smoke tests require a separate explicit test boundary; this view must not claim to have run them.
