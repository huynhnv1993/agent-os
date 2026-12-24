# Feature Specification: Quy trình có thể chỉnh sửa

**Feature Directory**: `specs/027-dynamic-workflows`
**Status**: Implemented, verified and deployed after separate user approval on 2026-12-16. No group workflow was automatically activated. See [verification](verification.md).
**Source**: [Approved proposal](../../docs/architecture/2026-12-16-dynamic-workflows-proposal.md), user reply “đồng ý”. Spec026 is already occupied by all-group knowledge.

## User Scenarios & Testing
- P1: Owner edits a data workflow in Vietnamese forms: add/remove/reorder collection, indexing, extraction and member-analysis steps; save draft, simulate, publish, run and inspect receipts.
- P1: Owner edits the group answer workflow: source selection (bot/archive), result/context limits, evidence threshold, answer instructions and fallback message. A published version is read by the text-only group answering path without rebuilding for subsequent edits.
- P1: A draft never changes an active run. Publishing requires a successful test of the exact content and compatible fresh worker capabilities. Rollback selects a previous immutable version for new runs.
- P2: Show three clear activities: edit, test, history; preserve unsaved values on API errors. Keyboard-accessible forms and ordered steps are sufficient; freehand canvas dragging is not required.

## Requirements
- FR01: A bounded typed acyclic graph with one entry, explicit next/true/false links, known node kinds, reachable nodes and valid evidence dependencies. No executable expressions or arbitrary URLs/commands.
- FR02: Separate drafts, immutable published definitions and pinned runs in `.bot/workflows/`; no SQLite schema or dependency changes.
- FR03: Compare revision on every draft/publish/rollback mutation. Atomic exclusive commit prevents lost updates across processes. Bounded journals fail explicitly at capacity instead of dropping history.
- FR04: Simulation reads real permitted retrieval sources and simulates model/writes. Optional model preview is queued to the existing worker with exactly one tools-disabled generation call on the visited path, then shows the answer in the console without sending or persisting knowledge.
- FR05: Data workflows use existing action adapters, one pass per worker turn. A deferred collection step does not unlock its successor. Cancellation takes effect between adapter passes; confirmed work is not undone. An interrupted non-idempotent pass is blocked for reconciliation, never blindly replayed.
- FR06: Persist only bounded trace metadata and redacted preview answers, never query/evidence bodies in historical trace. Active bot workflow traces distinguish response preparation from delivery. Production delivery keeps existing authorization, sanitizer and verifier.
- FR07: Existing groups without a published answer workflow keep the current behavior. This version handles explicit text questions without attachments, visual followups or replied messages; existing media/tool flows remain on their current path and are not advertised as configurable.
- FR08: Data scope remains account/group. Answer policy is one per Telegram group and uses an explicit source scope from its published definition. Cross-account scope conflicts are visible, never silently merged.
- NFR01: Session, same-origin, sandbox, group policy, opt-out and provenance validation stay mandatory outside the editable graph.
- NFR02: At most 24 nodes, 1 model node on each path, bounded configuration, 30-second model preview deadline, finite run/definition journals. Worker capability mismatch blocks publish/run with a useful message.
- NFR03: No package installation, production rollout, bot restart, git history mutation, new schedules or automatic policy activation is included. Local build and isolated browser QA are included; restarting the owner console for local review is separate from bot deployment.

**Subsequent rollout authorization:** after implementation and local review, the user explicitly approved updating `cuc-suc-bot` and checking workflow readiness. This authorizes the one-time worker rollout recorded in verification; it does not select or activate a group workflow.

## Success Criteria
- Editing a source, threshold or instruction changes real adapter invocation/result under the same runner used by preview and live text workflow.
- Integration tests prove no write/action adapter calls in simulation and no Telegram calls in model preview; cover invalid graphs, CAS conflicts, rollback, pinned versions, waiting, cancellation, restart uncertainty and permission rejection.
- Scoped regressions, typecheck and build pass; browser verifies the full draft → test → publish flow with synthetic data and a compatible test worker, plus responsive/error states.
