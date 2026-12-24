# 015 — Repair admin collection and knowledge visibility

## Context and acceptance
The deployed pull handler returns success without calling the archive. The current collector fails startup with EEXIST on a writer lock from an earlier container. Console jobs become running before worker acknowledgement; RAG indexing ignores the selected group; member/domain buttons only acknowledge. Screens do not show member profiles or persisted cognitive relationships. Effective group policy remains authoritative. The owner explicitly reaffirmed on 2026-12-15 that “AI khắp mọi nơi” is reactivated; preserve the current enabled configuration and do not reinstate the earlier exclusion.

1. Pull executes the existing account collector in bounded, serialized passes. A durable request remains running until visible history and a full media sweep are reconciled. Keep file/rate/time limits, account isolation, cancellation and protected-media behavior.
2. Persist queued/running/completed/failed outcomes, worker availability and progress. Never report completion for an unavailable observer, a stub or another group's work. Resume jobs after console/worker restart; reject excluded groups on both sides.
3. RAG indexing targets the selected group and reports actual counts/model readiness. Retrieval remains explicitly lexical. Display stored sources and graph relationships without inventing edges or treating embeddings as cognitive assets.
4. Show stored per-member profiles, timestamps and counts, excluding opted-out profiles. Make profile analysis use the existing scoped service; domain extraction stays explicitly unavailable until it has a real executor.
5. Show saved images and explain pending/failed previews. Keep existing MIME validation and group authorization.

## Boundaries
No dependencies, schema migrations, automatic archive-to-shared-RAG admission or deletion of user data. A stale writer lock may only be quarantined after all writers are proven stopped. Deployment and policy restoration must be explicit operational steps with rollback evidence. Preserve the current visual design.
