# Implementation Plan: Dynamic workflows

## Summary
Reuse the TypeScript/Zod backend, vanilla JS owner console, sandbox and action worker. A small typed runner dispatches existing adapters. No new framework or database.

## Technical Context
- `ConsoleData.ref/retrieval` supplies existing group/provenance checked retrieval.
- `executeAdminAction` supplies real data effects; `startAdminActionWorker` supplies the existing worker lifecycle and heartbeat.
- `createAiQueryPipeline` retains cooldown, mute, queue, sanitizer and verification; a focused adapter handles only an explicitly published eligible text workflow.
- Host and Docker share `workspace`; test atomic hard-link commits on the host filesystem. Runtime readers fail closed on corrupt/unknown schemas.
- Source knowledge graph tools are unavailable in this session; direct source reads are the evidence. Local Spec Kit has templates/constitution but no check-prerequisites script, so prerequisite validation is manual.

## Constitution Check
No change to authentication, publishing authorization, sandbox or opt-out. Model requests disable tools and outputs remain data. No new endpoints selected by configuration. Workflow publication is owner-console only and requires the existing same-origin write boundary.

## Project Structure
- `src/workflows/definition.ts`: schema, catalog, defaults, validation and digest.
- `src/workflows/runner.ts`: shared deterministic graph traversal and bounded trace.
- `src/workflows/store.ts`: draft/version/history persistence, optimistic revisions.
- `src/workflows/worker.ts`: data and model-preview execution, deferred passes and cancellation.
- `src/admin/workflows.ts`: endpoint application service and permitted adapters.
- `src/admin/web/workflows.js`, `workflows.css`: editor/test/history.
- `src/telegram/workflow-answer.ts`: narrow live answer adapter.

## Component Design & Contracts
`GET /api/workflows?group=...&kind=data|answer` returns catalog, document (revision/draft/active/versions/test), validation, worker readiness and bounded runs. `POST /api/workflows` takes operation save/test/publish/rollback/run/cancel, group/kind and revision or run ID as appropriate. Save body contains definition. Mutations use current owner cookie and exact same origin. Maximum body 64 KiB.

Definition: schemaVersion=1, name, kind, scope, entry, nodes. Node: id, type, config, next; condition additionally otherwise. Config is schema checked per type. Answer nodes: start/retrieve/condition/answer/text/end. Data nodes: start/pull_all/index_rag/analyze_members/extract_domains/end. Edges carry a typed run context, never privileges.

Draft and active state use bounded immutable numbered revisions committed with an exclusive hard-link from a complete temporary file. Versions are content-addressed definitions. Runs pin a definition/hash; the worker alone updates run execution state atomically. Cancellation is a separate intent record. A process that encounters an executing step owned by a previous worker marks it uncertain rather than invoking it twice.

Runtime flow: UI draft → schema+graph validation → shared simulation runner → exact digest test receipt → publish with compatible heartbeat → immutable version → pinned real runner → trace. Failed/blocked steps stop the path; unvisited branches are explicitly skipped.

## Verification Plan
Definition/property tests, store conflicts and reload, worker deferred/cancel/restart integration, HTTP auth/origin/payload tests, text workflow adapter tests, existing admin/worker/AI pipeline regressions. Browser QA uses a temporary synthetic workspace and an ephemeral HTTP fixture, like the HTTP integration tests; it never opens a second console for the real workspace. The fixture stops after 20 minutes or SIGINT/SIGTERM. The real owner console keeps fixed port 59009. No live messages or model calls are necessary for automated checks.

## Failure modes / trade-offs
- Interrupted unknown external effects require reconciliation, not an exactly-once claim.
- Data simulation proves topology and expected steps, not production write readiness.
- New capabilities need code adapters once; supported arrangements and settings are editable without code.
- Worker deployment is required once for this feature; later workflow edits need no deploy/restart.
- Data enqueue uses an exclusive numbered claim per scope before exposing the run to the worker. A crash between claim and run creation blocks that scope for reconciliation; it never silently schedules a second pass.
- The 30-second response deadline does not cancel the underlying provider request: the existing provider interface has no AbortSignal. A late result cannot be delivered by the expired workflow call.
