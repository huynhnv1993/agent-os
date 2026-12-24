# Implementation Plan: Autonomous Action-Grounded RAG & Visual Diagram Annotation

## Summary
Close the broken feedback-to-action loop by adding a pixel-faithful `annotate_image` tool (`sharp` + SVG), extending visual follow-up retention and constructive-cue detection, coupling Cognitive RAG `requiredTools` and `tool_preconditions` back into `tool-router` before prompt construction, supporting multi-user thread-level causal/Darwinian attribution, compiling causal diagnoses into 384d-embedded Action Playbooks, adding a `HOLLOW_PROMISE` Pre-Flight verifier gate, and seeding Global Vault with canonical Action Playbooks.

## Technical Context
- **Runtime**: Node.js >=22, TypeScript 5.9 (ESM `NodeNext`), `grammY`, `node:sqlite`, `sharp`, `@huggingface/transformers` (384d ONNX embeddings), `vitest`.
- **Layering**: `config/` -> `security/` -> `storage/` -> `ai/` -> `telegram/` -> `index.ts`.

## Constitution Check
- Local `sharp` image compositing runs strictly inside `SANDBOX_ROOT` (`uploads/` -> `outputs/`) via `SandboxFs.resolveReadableImage`.
- Outbound group photo publishing still goes through `GroupPublisher.publishPhoto` (Bot Admin Gate).
- `requiredTools` stored in `cognitive_assets` are validated against actual `aiActionSchema` action names; poisoned text still blocked by `detectMemoryPoisoning` + `redactSensitiveText` + `deidentifyTextForVault`.

## Project Structure
- `src/ai/action-schema.ts`: Add `annotate_image` schema + `KNOWN_AI_ACTION_TYPES` set.
- `src/telegram/photo-tools.ts`: Expand `VISUAL_ANAPHORA_PATTERN` & `PHOTO_QUESTION_OR_TASK_PATTERN`; add `buildImageAnnotationSvg()` & `annotateImageToSandbox()`.
- `src/telegram/actions/image-annotate-action.ts`: Handler for `annotate_image`.
- `src/telegram/action-executor.ts`: Dispatch `annotate_image`.
- `src/ai/thread-tracker.ts`: Extend `resolveRecentPhoto` TTL windows (10m active thread, 5m speaker/group).
- `src/ai/context-budgeter.ts`: Prevent constructive feedback & visual tasks from downgrading to `lite` budget.
- `src/storage/lesson-queue.ts`: Add `detectConstructiveActionCue()`.
- `src/storage/cognitive-asset-store.ts`: Add `required_tools_json` column + schema migration + `requiredTools` field & validation; preserve `requiredTools` in `promoteToGlobalVault` & `enrichAsset`.
- `src/storage/causal-learning-db.ts`: Add `getLatestTraceForChat()` / reply-matched lookup.
- `src/ai/tool-router.ts`: Add `annotate_image` guidance + `mapToolsToGroups()`.
- `src/ai/prompt-builder.ts`: Add image dimensions hint, `annotate_image` guidance, Act-Now rule, and `extraToolGroups` support.
- `src/ai/cognitive-rag.ts`: Render `requiredTools` hint, expose `requiredTools`, and allow controlled cross-user feedback fallback when `allowCrossUserFallback: true` (preserving H-2 isolation by default).
- `src/ai/causal-engine.ts`: Support `embedder`, compile/enrich Action Playbooks (`requiredTools`) on `TOOL_OMISSION_OR_BAD_ARGS` & `REASONING_OR_BOUNDARY_ERROR`, add `HOLLOW_PROMISE` check to `verifyBeforeSend()`.
- `src/ai/default-action-playbooks.ts`: Canonical Action Playbooks for Global Vault seeding + idempotent `ensureDefaultActionPlaybooks()`.
- `src/telegram/ai-query-pipeline.ts`: RAG-assisted tool group augmentation, lazy photo re-attachment, multi-user trace/feedback attribution, and `HOLLOW_PROMISE` Pre-Flight integration.
- `src/telegram/bot.ts`, `src/index.ts`, `src/ai/memory-consolidator.ts`: Wire `embedder` to `causalEngine`, seed & embed Global Vault playbooks on startup, and auto-promote proven (`helped >= 2 && regressed === 0`) group playbooks in consolidation / feedback.

## Verification Plan
- `npm run typecheck`
- `npm run build`
- `npm test` (including new `tests/v17-autonomous-action-rag.test.ts` covering `annotate_image`, visual retention, multi-user causal attribution, RAG->tool coupling, hollow-promise interception, and Vault seeding/promotion).
