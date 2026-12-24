# Contextual agent execution: assessment and proposed design

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](../../specs/012-intelligence-and-learning/code-wave14.md).

**Theo dõi đợt 13 — 15/12:** [Context freshness, source accounting và DNS pinning](../../specs/012-intelligence-and-learning/code-wave13.md); **22/33 task hoàn tất cục bộ, 11 task mở.** [Các quyết định tiếp theo](../../specs/012-intelligence-and-learning/pending-decisions.md). Các mốc phía dưới là lịch sử.

**Theo dõi đợt 12 — 15/12:** [Kế hoạch còn lại](../../specs/012-intelligence-and-learning/remaining-plan.md), [quyền ghi và kho tri thức](../../specs/012-intelligence-and-learning/code-wave12.md): **21/33 task**, 214/214 scoped tests, typecheck/build đạt. Mười hai task và model/human gates còn mở; các mốc dưới đây là lịch sử.

**Wave 11 follow-through:** [Canonical paths, analytics evidence and downloader fixes](../../specs/012-intelligence-and-learning/code-wave11.md), 105/105 scoped tests. T005 complete; context persistence and independent model evaluation remain open.

Historical status at initial review: proposal, not yet implemented. Reviewed on 2026-12-14, Asia/Bangkok. Spec 005 was subsequently implemented; see the follow-through section and its verification below.

**Consolidated update — 2026-12-15:** intelligence, human interaction and reliable knowledge learning are the highest product priority. Use the [current system report](2026-12-15-system-review.md), [Spec 012 plan](../../specs/012-intelligence-and-learning/plan.md) and [task backlog](../../specs/012-intelligence-and-learning/tasks.md). Remaining contextual work maps to WP-03; outcomes/learning to WP-07/WP-04. Original findings and implementation evidence below are historical, not a new runtime check. The [120-family evaluation contract](../../specs/012-intelligence-and-learning/evaluation.md) supersedes the earlier generic completion target; its gates have not been achieved yet.

## Decision

Refactor the context, tool, artifact, and execution-result contracts around the existing bot. First establish an end-to-end path from an authorized request to observable task completion. Do not start by adding a mandatory planning model call to every message, changing model providers, or fine-tuning.

The primary failure is broken information flow: available history and files do not reliably reach the model together with the tools needed to use them. More persuasive instructions cannot restore missing input bytes or unavailable capabilities.

Use structured output and retrieval with the current model first. A separate semantic resolver/planner is an experiment to justify with held-out results, not a prerequisite assumed to improve every turn.

## Scope and method

The system boundary is one Telegram request, its permitted conversational context and artifacts, retrieval, provider adapters, tool execution, delivery, and subsequent outcome feedback. Accounts, model training infrastructure, unrelated group intelligence, and deployment infrastructure are outside this decision.

This is a mixed problem: deterministic wiring defects are expert-analyzable; language interpretation and retrieval quality require empirical probes. Evidence strength takes precedence over simplicity; among equally supported interventions, prefer reversibility and lower complexity.

Assessment combines differential diagnosis with a system feedback map. The four requested skills were read: deep-think, deep-study, deep-learn-ai, and thinking-systems. No training, external model evaluation, Telegram posting, or production configuration change was performed for this assessment.

## Findings and confidence

| Finding | Evidence | Implication |
|---|---|---|
| History retrieval works on explicit wording | Actual turn traces show four automatic RAG hits and executed history/media tools for the explicit request. The following recollection request executed search_history with ten audit hits. | RAG is not globally disabled; replacing the entire retrieval subsystem is not justified. |
| A continuation is incorrectly treated as casual chat | Replaying the deployed router/budgeter for the reported continuation gives lite, Auto-RAG false, and only expressions/web. The actual trace agrees. | Utterance length and keyword matches must not remove the ability to resolve conversational references. |
| Retrieval can run without resolving the task | The last reported request has four automatic RAG hits, three of which are unrelated greeting/emotional-chat Q&A. Its actual routed groups include image_edit, but no history group; no tool executed. | A hit count is not evidence sufficiency. Rewriting, relevance checks, and capability availability must use conversational context. |
| The original diagram is available | Local download msg633 exists; the image was opened and verified as the beacon floor plan. The media index also contains its caption and scene summary. | Asking for re-upload before resolving stored resources was premature. |
| The OpenAI-compatible adapter sends no image content | A mocked HTTP capture of the deployed build, using an attached-image request, produced two string messages, zero image parts, a local path reference, and an exposed annotate_image tool. | Fixing selection alone still cannot make a remote model see the diagram. This proves payload omission, not whether the configured endpoint supports vision. |
| The execution budget permits only two action-bearing model rounds | MAX_REACT_STEPS is three; round three clears allowedActions and forces final synthesis. | Discovery, image resolution, inspection, and annotation may not fit even when correctly selected. A batch can contain several tools, so this is not a two-tool limit. |
| Tool attempts and successful outcomes are conflated | executedTools is populated before execution on serial paths; ActionObservation contains only tool and output text. | A verifier cannot equate a tool name in this list with completed work or delivery. |
| Existing tests do not establish end-to-end visual competence | Seventeen tests across openai-chat-provider, disentangled-threads-v6, and v17-autonomous-action-rag passed. Relevant tests use mocked model responses/embeddings and prescribed annotations. | Passing tests demonstrate component contracts, not correct model grounding on an old image. |

Source anchors: `src/telegram/ai-query-pipeline.ts` (routing before context, lines 330-479; dynamic groups and photo lookup, 616-697; bounded loop, 726 onward); `src/ai/context-budgeter.ts` (lite gate); `src/ai/query-rewriter.ts` (regex eligibility); `src/ai/openai-chat-provider.ts:51`; `src/ai/generation-context.ts`; `src/telegram/actions/types.ts`; `src/telegram/action-executor.ts:204`; `src/storage/group-sync-service.ts:449`; `src/ai/thread-tracker.ts:473`.

### Unresolved, not assumed

- Exact context supplied to the failed turn was not retained. Thread fragmentation is a plausible contributor, not a proven cause of that specific reply.
- The latest media state has an all-filter cursor at the end of history. Missing per-call arguments prevent proving that resume caused the zero-item result. Zero new files does not mean no usable existing file.
- The configured provider's acceptance and visual accuracy on multimodal requests remain untested.
- The observed latency samples are a handful of turns, not a p95 or a calibrated model comparison.

## System map

Stocks and flows:

- Conversation/task context: incoming messages, tool results, and user approvals enter; context limits, thread selection, restarts, and TTLs remove visibility.
- Stored media: downloads enter a filesystem; visual metadata enters a separate index. A downloaded file currently does not provide a durable handle directly usable by every downstream step.
- Q&A and learned assets: replies and summaries accumulate; retrieval injects selected material back into future turns; corrections and outcome feedback change selection signals.
- Work in progress: unresolved references and missing inputs require additional tool rounds, but a fixed final round can terminate the task before its dependencies are available.

Observed cross-turn disconnection is sufficient to prioritize information flow. A harmful reinforcing loop is also plausible: generic reply -> stored Q&A -> retrieved generic reply -> another generic reply. Existing feedback uses lexical overlap/topic continuity as a proxy for helpfulness, so this loop can receive misleading credit. Its influence on this particular incident is not measured.

A balancing loop should instead be: requested outcome -> attempted actions -> verified result -> continue or stop. Unknown outcomes remain neutral. User silence, topical similarity, and mentioning a lesson are not success signals.

The recurring structure resembles fixes that fail: keyword-specific safeguards repair one wording but leave paraphrases and connected stages uncovered. Increasing history limits or step counts alone would be a low-leverage intervention.

## Proposed execution contract

```mermaid
flowchart LR
  A[Current request and verified permissions] --> B[Relevant conversation and task context]
  B --> C[Model chooses answer, retrieval, discovery, action, or clarification]
  C --> D[Policy and schema validation]
  D --> E[Scoped history and media resolution or action execution]
  E --> F[Typed results and real multimodal inputs]
  F --> C
  E --> G[Outcome and delivery verification]
  G --> H[Final reply and evidence-based feedback]
```

### 1. Context must precede semantic selection

Assemble a bounded context packet containing the current user request, the explicit reply chain when present, recent relevant exchanges with that user, and known task/resource references. Preserve a small adjacent conversational window when semantic threading is uncertain; do not replace all nearby context with a newly created one-message thread.

Separate current instructions, quoted history, previous assistant proposals, and tool observations. An old assistant promise is evidence of a proposed task, not permission to perform every historical action. A current request to continue can authorize the uniquely resolved task; several plausible tasks require a focused clarification.

Initially reconstruct task context from existing interactions and message references. Introduce a separate durable task store only if restart/resumption evaluation demonstrates a gap. Do not use long-term MEMORY.md writes as a substitute for working context.

### 2. Retrieval must remain available

Provide a small set of scoped, read-only retrieval capabilities independent of keyword routing. A short greeting need not invoke them, but a short continuation must be able to. Separate discovering a tool from authorizing its execution.

Reuse the action schema as the registry source. Add accurate capability, input/output, and side-effect metadata. Prefer a small contextual shortlist with a discovery escape hatch over permanently hiding tools on a keyword miss. Retrieval ranking may suggest capabilities; it must not grant permissions. Classify side effects from actual handlers, not names such as analyze or search.

Use the normal model call to choose answer/retrieve/discover/act/clarify. Add a separate resolver only if a controlled evaluation shows that the integrated approach cannot resolve references reliably. Do not maintain competing independent LLM routers and regex routers.

### 3. Resolve artifacts, then provide actual model inputs

Introduce a focused resolver using the existing media index, download inventory, and MTProto client. A result identifies the originating chat/message, media type, local availability, integrity/size information, and an opaque artifact ID. The application, not the model, resolves that ID to an authorized sandbox path.

Prefer verified existing bytes; if absent, fetch the specific source message. Explicit bulk-download requests use a separate bounded workflow. Distinguish refresh-from-newest, resume-from-cursor, and missing-file repair in the tool contract; do not infer these modes from a success-looking zero count.

Separate lookup from publication: the existing search_photos action sends messages and does not return a reusable image handle. The new lookup/materialization path should supply that handle without posting. Index updates and stored files need a common identity; do not assume a download automatically became searchable.

Extend generation input to typed text/image parts. The selected adapter must send supported image content, not a server-local path, and must preserve it through relevant follow-up/fallback calls. Check capabilities before switching providers. Native tool calls should retain their identifiers and structured results where the provider supports them; a text-envelope adapter must preserve equivalent application state explicitly.

### 4. Verify outcomes, not tool names

Tool results should distinguish attempted, succeeded, failed, and partial operations, with structured evidence such as artifact IDs and a delivery receipt when available. A valid annotation request and an output file do not establish that annotations are semantically correct; validate geometry/file properties mechanically and inspect visual correctness against the requested targets.

Let the loop stop on completion, a genuine missing user decision, an external failure, cancellation, or configured time/token/tool budgets. Detect repeated identical failing actions. Reserve final synthesis budget, and never label budget exhaustion as success. This is a bounded foreground request loop, not a new unattended automation.

Preserve per-chat serialization and recheck group policy before side effects. Retries of posting or persistent changes need deduplication/reconciliation so a timeout does not duplicate the action. Image publication must still pass existing group/admin policy.

### 5. Outcome feedback must not reward repetition

Retain raw conversation for recall, while distinguishing historical dialogue from verified procedural evidence. Do not delete unsuccessful replies merely to improve metrics. Retrieval should reject irrelevant candidates or abstain instead of treating a top-k rank as calibrated confidence.

Only confirmed task outcomes or meaningful user feedback should strengthen procedural assets. Ambiguous continuation and silence remain neutral. This change is adjacent to the immediate bug but necessary before describing the system as self-improving.

## Ranked interventions and side effects

| Priority | Intervention | Benefit | Risk and control |
|---|---|---|---|
| 1: information/contracts | Context continuity, artifact handles, real image transport | Gives the model the evidence needed to act | Context bleed or unauthorized files; enforce chat scope, provenance, sandbox and size limits. |
| 2: decision rules | Context-aware tool access with read-only discovery | Removes wording-specific dead ends | More tokens/tools; use a bounded shortlist and measure completion per cost. |
| 3: feedback/loop | Structured outcomes and bounded continuation | Prevents false completion and repeated ineffective learning | Duplicate side effects or endless retries; deduplicate and bound progress. |
| 4: measured optimization | Query rewrite/reranking, optional separate planner, provider comparison | Can improve residual semantic errors | Extra latency/overfitting; require held-out improvements. |
| Not justified now | Fine-tuning, multi-agent framework, database replacement, larger models by default | No demonstrated need | Would add cost without repairing missing inputs. |

## Baseline, compute, and evaluation contract

No training dataset or model-weight change is justified by current evidence. Use structured output plus retrieval at the start of the adaptation ladder. Additional local training VRAM requirement is zero for this design; actual remote vision cost and local image-processing peaks must be measured, not inferred from model names. Reuse the existing CPU embedder.

Current end-to-end samples include roughly 2.6 seconds for the failed short continuation and 12 seconds for the explicit multi-tool request. They demonstrate why speed alone is an unsuitable objective; they do not establish latency percentiles or a service-level target.

First build a timestamped replay fixture of the incident and synthetic diagrams whose intended regions are known. Freeze storage as it existed before each request, including learned assets. Exclude later answers, retrospective summaries, and future tool results to avoid leakage. Keep development and held-out sets split by whole conversation/task family, not adjacent paraphrases.

Suggested initial held-out coverage is 40 independent conversations across indirect references, interleaved users, multiple candidate tasks, old/local/missing media, restart recovery, denied actions, and provider/tool failures. Exact sample size and API spending are to be agreed before running paid evaluations. Repeated runs report variability rather than a single lucky success.

Measure task completion with correct evidence/artifact, reference-resolution accuracy, relevant-evidence recall, unnecessary clarification, wrong-asset selection, unsupported success claims, unauthorized side effects, and end-to-end latency/token/tool use. Record attempted and successful calls separately. Suggested release targets are at least 95% completion on the defined unambiguous executable held-out cases and zero observed unauthorized effects or unsupported success claims in the release tests; these are proposed gates, not achieved results or universal guarantees.

Use ablations on the same snapshots:

1. Current implementation as baseline.
2. Restore conversational context and retrieval access.
3. Add artifact resolution and actual image input.
4. Add typed outcomes, budgeted continuation, and corrected feedback attribution.
5. Only then compare optional dedicated planning, reranking, and alternate providers under equivalent inputs/tools/budgets.

A separate planner is accepted only if it improves held-out task completion enough to justify measured latency and token cost. If the integrated model already succeeds, omit it. If one isolated repair fully resolves all tested failures, narrow the refactor accordingly.

## Implementation sequence and acceptance

1. Freeze the reproduction and add missing contract probes: actual image payload, cross-turn reference, available capabilities, artifact resolution, and success/delivery evidence.
2. Implement the smallest vertical slice through the existing pipeline, generation/provider types, media services, and executor. Extract focused modules only at these boundaries; do not rewrite unrelated handlers.
3. Run scoped regression and held-out evaluations, then review outcomes before deployment. Keep the disabled group excluded. Run synthetic/offline tests with Telegram side effects replaced; any live messaging evaluation requires explicit authorization.

The important acceptance scenario is a user approving an earlier proposed operation on an old image: the bot identifies the referenced task, locates the correct source, consumes actual image content, performs the authorized transformation, and reports the observed result. It must also correctly abstain when two plausible tasks or diagrams remain unresolved.

Diagnostic questions for design review:

- Can a short continuation retrieve its antecedent without matching a Vietnamese keyword list?
- Can an old photo become a validated image input after restart without re-upload?
- If a tool appears in the trace, what proves it succeeded and its output was delivered?
- Can retrieved history or another participant's message accidentally authorize a write?
- Does an optional planner improve held-out success after the input contracts are fixed?

The first practical experiment is the paired replay: the same continuation and diagram with the current pipeline versus the corrected context/artifact/vision contracts, using synthetic endpoints and no Telegram posts. This is the smallest test of the proposed mechanism.

## Implementation and deployment follow-through

Implemented feature 005 and deployed on 2026-12-14. The implementation preserves adjacent dialogue, adds schema-derived capability discovery, introduces chat-scoped media lookup/loading, sends real image inputs, and records typed tool outcomes with bounded execution. No incident-specific application routing, new framework, package, or database migration was added.

Validation: 60 focused tests passed across seven files, TypeScript build passed, and a live synthetic image probe on the configured model passed. The new container remained healthy throughout bounded monitoring with zero restarts or critical startup errors; all 25 disabled-group file hashes were unchanged.

See [feature verification](../../specs/005-contextual-execution/verification.md) for exact timestamps, artifact checks, monitoring measurement correction, and remaining limits. Live Telegram conversational quality and broad model-evaluation success rates were not established by the synthetic probe.
