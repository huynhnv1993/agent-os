# Plan

1. Reproduce eligibility failure with a temporary SQLite fixture before changing retrieval.
2. Add a typed request and chat-scoped entity resolver; apply storage predicates before candidate limits.
3. Make legacy search retrieval-only. Add selected-artifact publication, using existing load/crop/publisher and consent components.
4. Carry request/evidence across ReAct steps; expose previous request as correction context only. Record structured outcomes and source/output references without pixels or embeddings.
5. Review trust boundaries, retries, alternate publishing paths and enum consumers. Run focused integration tests, typecheck/build and a no-post semantic probe.
6. Rebuild/recreate the previously authorized deployment only after checks; verify health and disabled-group preservation.

No new framework or persistent schema. Trade-off: uncertain face matches cause clarification rather than an incorrect image. A model can still misinterpret a request, so deterministic tests and live semantic probes are distinct evidence.
