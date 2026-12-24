# Contextual execution verification — 2026-12-14

## Scope and implementation

The conversational pipeline now supplements semantic-thread history with bounded adjacent turns. Non-scheduled action-enabled turns always expose history lookup, media discovery/loading and schema discovery. The keyword router remains a candidate-selection optimization. Additional capabilities are derived from the existing Zod action union and filtered through the executor's shared role policy. Explicit memory intent validation remains required after discovery.

Media lookup returns candidates without publishing. Artifact resolution verifies membership in the current chat's existing media index, reuses local downloads, and fetches the stored source message when necessary. Photos retrieved by normal media sync are indexed, including previously downloaded items encountered again. FTS matches may be returned beyond the recent 200-photo window. This does not automatically scan or backfill all historical media.

Prepared image pixels are resized, orientation-normalized and transmitted as image data parts. Each image retains its artifact ID and verified source path. Unsupported adapters use a configured compatible fallback or fail explicitly. Annotation requires an image actually supplied to the model. Publication success is observed only after Telegram's send operation resolves.

Tool execution defaults to six action rounds plus a final synthesis round. `AI_MAX_TOOL_ROUNDS` and `AI_TURN_BUDGET_MS` are configurable. The time budget prevents starting subsequent actions; it does not cancel an already-running external action. Identical action objects cannot execute twice within one request. Repeated failed rounds stop further work; denied-only rounds proceed to final synthesis. Images are limited to three per request.

New retrieval and critical existing handlers report success/partial/failure/denial. Metrics persist `toolResults` separately from legacy attempted tool names. Legacy handlers without explicit outcome evidence remain `unknown`. Ambiguous follow-up dialogue does not earn positive cognitive feedback.

## Checks

- `npm run typecheck`: passed during implementation.
- `npm run build`: passed on final source before Docker build.
- Focused Vitest run: **60/60 passed, 7 files**: `e2e-ai-pipeline`, `media-retrieval`, `openai-chat-provider`, `action-authorization`, `disabled-groups`, `v17-docker-sync-media`, `agent-v2`.
- Coverage includes fragmented thread context, discovery, scoped old-image lookup/load, real image serialization, adapter fallback/rejection, cross-chat denial, publication failure, duplicate publication, loop/deadline limits, memory authorization and disabled groups.
- Live configured-model vision probe: **passed**, `gpt-6-sol`, 3056 ms. Expected circle center `(56.40625%, 26.5%)`; returned `(56.4%, 26.5%)`. See `vision-smoke.json` and reproducible `vision-smoke.mjs`. No Telegram messages were sent by this probe.

## Review and limits

Focused source review covered trust boundaries, parameterized SQL, newly added action variants, permission consistency and outcome propagation. No new dependency, database schema, framework or model-training component was introduced. Existing unrelated dirty changes were preserved.

Tests prescribe model actions for deterministic orchestration checks. The live probe proves one image request reached the configured model and produced grounded coordinates; it does not establish broad semantic success rates or live Telegram end-to-end quality. Automatic RAG remains budgeted; lookup tools stay available on lite turns. Older unindexed images still require a normal history/media sync or additional indexing, and ambiguous candidates may require clarification. Existing legacy outcomes remain explicitly unknown rather than verified successes.

## Deployment and monitoring

- Docker build and Compose recreate completed successfully. Image: `sha256:44615b854fb915d0e51aa2bf43878604d8ecedf9b4cdbd39dfc4ad5eed500129`.
- Container started at **12:31:24 UTC+7**. Bounded event monitoring ran **12:32:33–12:34:33 UTC+7**, with a follow-up heartbeat check at **12:35:05 UTC+7**.
- Healthy, zero restarts, zero adverse events, zero critical or warning log lines in the captured startup interval. MTProto connected; proxy circuit closed; event-loop lag 0 ms; RSS approximately 496 MB.
- Heartbeat age was 3.7 seconds at the monitoring boundary and 6.014 seconds at the independent Node.js follow-up check.
- The first PowerShell report miscalculated heartbeat age by seven hours after stringifying an automatically parsed DateTime. The monitor now preserves UTC DateTime semantics. The stored report was corrected using its original end/heartbeat timestamps, with the correction explicitly recorded; the independent Node.js check corroborated freshness.
- **25/25 disabled-group file hashes unchanged**, no added or removed files. `DISABLED_GROUP_IDS` still excludes the requested group. Provider remains `openai-compatible` / `gpt-6-sol`.
- Six deployed JavaScript modules match the tested local build after newline normalization. Runtime `sharp` encoding and always-available core tools were checked inside the running container. See `runtime-artifact-check.json`.
- See `deployment-baseline.json` and `deployment-monitor.json` for reproducible evidence. Monitoring was bounded to this session; no recurring automation or test Telegram messages were created.
- Rollback, if required, can reuse the previous locally retained image `sha256:7445f9cd9d640245d20af498dbee365f3f090bd2daf3221da8c4f314d35cb65a`. No persistence migration was performed.
