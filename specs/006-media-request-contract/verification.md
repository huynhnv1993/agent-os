# Verification and review — 2026-12-14

## Implemented scope

The existing incident reproduction identified a subject predicate bypassed by text relevance. The new regression failed against the old predicate, returning an unrelated uploader's image. Retrieval now applies all required subjects and sender constraints before ranking. Eligible old scene matches also survive the recency window.

`find_media` accepts a typed request, returns source/evidence metadata, and only unlocks `publish_media` after candidates are available. `search_photos` is now a retrieval-only compatibility alias. Selected-artifact publication reloads metadata in the current chat, enforces request eligibility, and creates a face crop only from one high-confidence registered match. It never substitutes uploader identity or the first spatial face. Existing sandbox, group publisher and consent components remain in use.

Each ReAct turn owns its candidates and publication attempts. Previous requests are bounded context only (same chat and caller, 30-minute expiry, maximum 100 contexts), not permission to reuse an artifact. The current request can update subject, sender and output semantics. Metrics record media outcomes separately from operational `ok`. Audit evidence contains request IDs/constraints and artifact references, not face vectors or image bytes.

## Tests and model evidence

- Red regression: old code returned two photos where only one satisfied the required subject.
- Focused verification: **86/86 tests across 9 files passed**: `media-request-contract`, `media-retrieval`, `e2e-ai-pipeline`, `multimodal-face-v8`, `disabled-groups`, `action-authorization`, `openai-chat-provider`, `agent-v2`, `v17-docker-sync-media`.
- Final `npm run typecheck` and `npm run build`: passed. After the final attempt-outcome correction, **17/17 contract tests** passed again.
- The new contract suite covers sender/subject reversal, all-subject requirements, explicit sender inclusion/exclusion, old records, ambiguous references, legacy search, exact crop pixels on a synthetic image, missing/borderline/duplicate matches, consent and repeated callback, publication failure, scoped candidates, alternate sending paths, deduplication and corrections.
- Integration coverage includes a correction over two pipeline turns: original publication succeeds, face request without an engine returns clarification and sends no original again.
- Configured-model probe using the real prompt builder and adapter: **6/6 passed** on `gpt-6-sol`, approximately 1.9–2.6 seconds per model request. Probes cover face intent, subject-versus-uploader correction, uploader-only retrieval, an alias, contextual correction and explicit uploader exclusion. No actions or Telegram posts were executed. See `semantic-probe.json`.
- Initial probe **0/6** exposed invented uploader conditions despite correct tool choice. The schema now represents unrestricted uploader explicitly with nullable fields and explains their semantic roles. The resolver also handles a combined reference through the existing entity graph, without extracting subjects from scene text. Before-results remain in `semantic-probe-before.json`.

## Review findings addressed

1. An eager new publish tool exceeded the existing casual-chat tool budget. It now becomes available dynamically after retrieval, preserving the budget rather than weakening its test.
2. Alternate image publication could bypass an active request. The executor routes constrained requests through selected-artifact publication.
3. Preparing a crop before consent changed the existing consent boundary. Crop creation is deferred until approval; repeated approval callbacks do not resend.
4. Recency limiting after identity filtering could still drop an old scene match among many eligible images. Text-hit candidates now precede the bounded candidate window.
5. A reserved publication key after failure must not be called “already published”. The outcome is `already_attempted`, explicitly unfulfilled; network ambiguity does not trigger a duplicate send in the same turn.

## Limits

No full-suite run, production face-accuracy benchmark or user-visible Telegram test was performed. The tests use real temporary SQLite, sandbox/image processing and orchestration with fake identity/transport services. Six model probes are evidence for these cases, not a general accuracy guarantee. Missing or stale indexed identities can still require investigation/clarification. No schema migration, model switch, dependency addition, commit or push is part of this change. Existing dirty work was preserved. Graph MCP discovery was unavailable, so review used direct source and scoped searches.

## Deployment

- Docker image rebuilt successfully and service recreated with `--no-build --wait`.
- Running image: `sha256:ba048d986350b994e7be555242106c9e4e502acd59f10e9e899b6f35480de026`. Previous image for rollback: `sha256:44615b854fb915d0e51aa2bf43878604d8ecedf9b4cdbd39dfc4ad5eed500129`.
- Container started at **13:07:19 UTC+7**. Event observation ran **13:07:44–13:08:29 UTC+7**, followed by the verification snapshot at **13:08:30 UTC+7**.
- Healthy, zero restarts, zero adverse events, zero critical startup log lines. MTProto connected; heartbeat age 5.173 seconds.
- **9/9 deployed modules** match the tested local build after newline normalization.
- Disabled-group policy unchanged; **25/25 disabled-group files unchanged**, no added or removed files. The checker derives disabled group IDs from configuration.
- Evidence: `deployment-baseline.json`, `deployment-events.json`, `deployment-check.json`, with repeatable `deployment-check.mjs`.
- Monitoring was bounded to this session; no recurring automation or Telegram probe messages were created. No production config or model was changed.

Review outcome: no remaining blocking findings in the Spec 006 scope. The evidence limits above remain applicable.

## Follow-up after the first real retry

The first runtime retry exposed a missing recognition-model asset that the original synthetic probes did not exercise. This was repaired and deployed with explicit model preparation/readiness handling. See [runtime readiness incident and recovery](runtime-readiness-incident.md) for the actual-engine replay, generated-crop evidence, current image and remaining consent/latency limitations. The deployment results above describe the original deployment, not the later recovery image.
