# Feature Specification: Autonomous Action-Grounded RAG & Visual Diagram Annotation

**Feature Directory**: `specs/002-autonomous-action-rag`
**Status**: Approved for Implementation

## User Scenarios & Testing

### P1 — Direct Visual Diagram Annotation (`annotate_image`) & Thread Photo Retention
- **Actor**: Any group member or Admin sharing a floorplan, schematic, screenshot, or diagram.
- **Flow**:
  1. User A sends a diagram image asking the bot to review it.
  2. Up to 10 minutes later in the same thread (or 5 minutes cross-thread), User B (or Admin) follows up without replying directly to the photo (e.g., *"Em nên khoanh, đánh dấu trực quan trên hình ảnh"* or *"chỉ rõ điểm yếu trên mặt bằng này"*).
  3. The bot re-attaches the recent photo automatically, routes `image_edit` (`annotate_image`), and draws crisp, pixel-faithful circles/rectangles/arrows and numbered callouts directly onto a copy of the original image via `sharp` + SVG overlay.
- **Acceptance**:
  - Original image pixels/text are never distorted by generative image-to-image models.
  - Follow-ups mentioning `khoanh`, `đánh dấu`, `chú thích`, `trên hình`, `sơ đồ`, `bản vẽ` within 5 minutes reliably resolve the recent group photo.

### P2 — Action-Grounded Cognitive RAG → Tool Router Coupling & Anti-Hollow-Promise Guard
- **Actor**: Bot AI query pipeline (`createAiQueryPipeline`) + `CausalSelfImprovementEngine`.
- **Flow**:
  1. `CognitiveRagEngine` retrieves matching `playbook` / `wisdom` / `algorithm` assets and `CausalSelfImprovementEngine` retrieves active `tool_preconditions`.
  2. Any validated `requiredTools` declared by matched Cognitive Assets or Preconditions automatically unlock the corresponding tool groups in `tool-router` (and resolve recent thread photo if an image tool is unlocked) **before** `buildAgentPrompt()`.
  3. System prompt enforces the **Act-Now** invariant: if the user asks to perform an improved action on the preceding turn and tools + data are available, execute immediately instead of promising *"rút kinh nghiệm lần sau"*.
  4. `verifyBeforeSend()` catches hollow *"rút kinh nghiệm lần sau / lần sau em sẽ..."* responses when actionable tools were available but not executed (`HOLLOW_PROMISE`) and forces a ReAct retry.
- **Acceptance**:
  - Paraphrased future queries hitting a Cognitive Playbook with `requiredTools: ["annotate_image"]` automatically unlock `image_edit` even if static regex cues didn't match.
  - Hollow promise draft replies are intercepted at 0ms when actionable tools remain unused.

### P3 — Closed-Loop Multi-User Self-Learning into Cognitive RAG & Global Vault
- **Actor**: Group Admin / Owner giving constructive feedback or correcting a bot answer to another user.
- **Flow**:
  1. Constructive action cues (*"Em nên..."*, *"cần khoanh..."*, *"khoanh lên ảnh..."*) trigger `shouldCaptureLesson = true` (preventing `CognitiveAutoCompiler` from saving a broken Q&A as a normal "success" Frankenstein asset).
  2. `CausalSelfImprovementEngine.diagnoseAndPatchFailure()` inspects the **chat/reply-aligned trace** (supporting cross-user feedback when User B critiques the bot's reply to User A), diagnoses `TOOL_OMISSION_OR_BAD_ARGS` or `REASONING_OR_BOUNDARY_ERROR`, creates/enriches a clean **Action Playbook** with `requiredTools` in `cognitive_assets`, and embeds all 3 aspects (`full`, `trigger`, `mechanism`) using 384d vectors.
  3. `CognitiveRagEngine` supports controlled cross-user feedback attribution when User B directly praises/corrects the bot's recent reply, allowing `helped_count` / `regressed_count` to evolve and safely promote proven de-identified assets (`helped >= 2 && regressed === 0`) or Owner-triggered vault promotions to `knowledge_vault.sqlite`.
  4. Built-in canonical Action Playbooks are idempotently seeded into Global Vault at startup.
- **Acceptance**:
  - Turn 1 (User A photo review) -> Turn 2 (Admin B constructive feedback) correctly attributes Turn 1's trace, creates a `tool_precondition` + embedded `playbook` (`requiredTools: ["annotate_image"]`) + `regression_case`, and skips `CognitiveAutoCompiler`.
  - Turn 3 with paraphrased prompt retrieves the learned playbook via Cognitive RAG and unlocks `annotate_image`.

## Requirements
- **FR-001**: New `annotate_image` action schema validated with Zod (`shape`, `xPct`, `yPct`, `wPct`, `hPct`, `toXPct`, `toYPct`, `label`, `color`, `caption`) and rendered locally via `sharp` + SVG overlay in `<200ms`.
- **FR-002**: `CognitiveAssetRecord` and SQLite schema support `required_tools_json` (`requiredTools: string[]`), validated strictly against real known action names in `aiActionSchema`.
- **FR-003**: `ai-query-pipeline` performs RAG-assisted tool group augmentation and lazy recent-photo attachment before `buildAgentPrompt`.
- **FR-004**: `CausalSelfImprovementEngine` compiles/enriches Action Playbooks with 384d dual-aspect embeddings when diagnosing actionable feedback, and `CausalLearningDb` supports chat/reply-target trace lookup.
- **FR-005**: `MemoryConsolidator` / startup seeds canonical Action Playbooks into Global Vault (`knowledge_vault.sqlite`) and supports auto-promoting verified (`helped >= 2, regressed === 0`) de-identified group playbooks to Global Vault.
- **NFR-001**: Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`), zero regressions on existing 191 tests, preserving H-2 per-user isolation on unrelated turns and H-3 single-reflection (no duplicate `ExperienceReflector` LLM call).

## Success Criteria
- **SC-001**: `npm run typecheck`, `npm run build`, and `npm test` pass 100%.
- **SC-002**: Dedicated E2E test verifies the exact multi-user diagram scenario end-to-end (photo -> delayed constructive feedback -> immediate `annotate_image` execution + hollow promise block + causal playbook compilation into RAG -> paraphrased Turn 3 retrieval & tool unlock).
