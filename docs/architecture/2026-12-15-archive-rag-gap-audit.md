# Archive / RAG gap audit

Read-only runtime audit, 2026-12-15 23:20–23:29 UTC+07. Detailed group metadata is kept only in the gitignored workspace maintenance report, not this architecture document.

Follow-up on December 16: the user approved deployment. Spec021 worker fixes and Spec024 owner archive lexical indexing/retrieval are now live; 33 archive index jobs were submitted. The findings below are the historical pre-change snapshot. See [Spec024 verification](../../specs/024-archive-rag/verification.md) for current evidence, ongoing backlog and remaining vector/media limits.

## Confirmed gaps
- 34 visible groups, 33 with account archive. Eleven archive histories were still incomplete; 22 had reached an empty history page. This cannot prove completeness of deleted/hidden Telegram history.
- All 34 latest index jobs completed with zero new embeddings. Thirty-two groups had no RAG sources. `index_rag` calls `backfillGroupEmbeddings` for sources already in bot RAG; it does not ingest archive messages or archive extraction results. This is an unimplemented ingestion boundary, not a stuck index queue.
- Twelve pull jobs remained open: one active, nine waiting, two retrying. Actual receipt progress and archive totals increased during the audit. At 23:29, 16,719 stored messages and 1,366 saved media were visible; 618 media were pending and two deferred.
- At the detailed 23:20 check, every one of 1,326 media marked saved existed with the recorded byte size. No checksum/content revalidation was performed. The 131 metadata-only records then observed were 126 webpage previews and five polls; they are not failed photo/video downloads. Two videos had generic source/I/O errors and backoff.
- The 28 failed/review-needed task records include 13 legacy receipts and 15 real historical failures. Of the real failures, three had later completed retries and twelve had later open retries. The monitor total is not a count of 28 currently stranded jobs.
- The live Docker image is still spec020. Its `pullGroup` awaits the active collector inside the admin action; spec021 collector-busy deferral and fair scheduling remain staged, not deployed. Candidate image identity was checked; deployment approval remains pending.

## Remaining implementation and release work
1. Apply the prepared spec021 worker release after deployment confirmation, retaining policy, queue, checkpoints and rollback. Verify new scheduling heartbeat and fresh progress receipts. It does not implement archive-to-RAG ingestion.
2. Design and implement an owner-only archive retrieval index scoped by account/group. Include eligible message revisions, source citations, deletion/protection/opt-out filtering, idempotent bounded batches and resumable progress. Keep admission to conversational bot memory explicit; do not silently republish cross-group content.
3. Distinguish indexing outcomes: no eligible source, already current, partial batch, and completed ingestion. Report source totals and remaining work; a successful empty embedding pass must not imply that archive data is searchable.
4. Diagnose source/I/O errors for the two deferred videos with bounded evidence. Preserve retry metadata and avoid mass requeue or quota increases without measured benefit.

No collector settings, group policies, database schema or Docker deployment were changed by this audit. The concurrently requested node-drag UI change is documented under Spec023.
