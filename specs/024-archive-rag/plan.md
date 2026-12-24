# Design

Context: index_rag only backfills existing bot sources, so archive-only groups never become searchable. Spec021 fixes scheduling but not this missing path.

Add ArchiveRagIndex with sharded JSON source records and per-request cursors in .bot/maintenance/archive-rag/<account>/<group>. Reuse extraction scope, opt-out and source eligibility checks; enforce fresh revision and content validation before committing and again before retrieval. Keep originals and bot SQLite unchanged. Each pass scans at most 150 messages and yields through the existing durable worker. New requests rescan current sources; a completed request replays its receipt.

ConsoleData exposes separate archive inventory and combines existing bot retrieval, indexed archive text and validated extraction hits with reciprocal-rank fusion. The existing read-only probe remains lexical and records actual retrieval, validation, ranking and context stages. The UI names source counts and indexing phase separately from bot embeddings.

Trade-offs: JSON avoids a new database/migration; shard and search bounds are explicit. Search validates candidate originals and caps reads, so broad queries may be partial. A snapshot pass cannot include messages arriving after its initial high-water mark; later index requests include them. No automated recurring index loop is introduced.

Deployment: finish verified Spec021 rollout, test the new slice, build a narrow candidate from the running image, preserve environment/policies/checkpoints, restart the existing host admin on 59009, enqueue one bounded index job per eligible group, and verify receipts plus source-backed retrieval. No dependency or auth changes.
