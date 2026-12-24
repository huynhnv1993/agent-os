# Tasks: Autonomous Action-Grounded RAG & Visual Diagram Annotation

- [x] T001 Add `annotate_image` Zod schema and `KNOWN_AI_ACTION_TYPES` export in `src/ai/action-schema.ts`
- [x] T002 Implement `buildImageAnnotationSvg` and `annotateImageToSandbox` + expand visual regex patterns in `src/telegram/photo-tools.ts`
- [x] T003 Create `src/telegram/actions/image-annotate-action.ts` and wire into `src/telegram/action-executor.ts`
- [x] T004 Update `GroupThreadTracker.resolveRecentPhoto` TTLs in `src/ai/thread-tracker.ts` and constructive-cue budget guard in `src/ai/context-budgeter.ts`
- [x] T005 Add `detectConstructiveActionCue` in `src/storage/lesson-queue.ts` and `getLatestTraceForChat` in `src/storage/causal-learning-db.ts`
- [x] T006 Add `required_tools_json` (`requiredTools`) support in `src/storage/cognitive-asset-store.ts`
- [x] T007 Add `mapToolsToGroups` & `annotate_image` spec in `src/ai/tool-router.ts`, and Act-Now + `annotate_image` + `extraToolGroups` in `src/ai/prompt-builder.ts`
- [x] T008 Upgrade `CognitiveRagEngine` (`requiredTools` + `allowCrossUserFallback`) in `src/ai/cognitive-rag.ts`
- [x] T009 Upgrade `CausalSelfImprovementEngine` (Action Playbook compilation with 384d embeddings + `HOLLOW_PROMISE` Pre-Flight gate) in `src/ai/causal-engine.ts`
- [x] T010 Create `src/ai/default-action-playbooks.ts` for Global Vault seeding + auto-promotion in `src/ai/memory-consolidator.ts` and `src/index.ts` / `src/telegram/bot.ts`
- [x] T011 Update `src/telegram/ai-query-pipeline.ts` with RAG-assisted tool routing, lazy photo attach, cross-user trace/feedback attribution, and `HOLLOW_PROMISE` check
- [x] T012 Add comprehensive unit & E2E tests in `tests/v17-autonomous-action-rag.test.ts` and run `npm run typecheck`, `npm run build`, `npm test`
