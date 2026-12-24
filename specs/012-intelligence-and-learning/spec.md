# Feature Specification: Intelligence, Interaction and Knowledge Learning

**Feature Directory**: `specs/012-intelligence-and-learning`
**Status**: In progress — WP-01/WP-02 implemented and locally verified on 2026-12-15; broader intelligence, learning and release gates remain open. See [current verification](verification.md).
**Product Priority**: Highest, explicitly requested on 2026-12-15 (Asia/Bangkok).

**Artifacts (2026-12-15):** [implementation plan](plan.md), [33-task backlog](tasks.md), [evaluation contract](evaluation.md), and [verification/status](verification.md). Nine work packages; seven tasks completed in the first local implementation slice. The [consolidated system report](../../docs/architecture/2026-12-15-system-review.md) preserves historical evidence and maps release gates F1–F7 alongside the intelligence priorities. Held-out/human evaluation thresholds supersede earlier proposals and remain unachieved. Historical findings and failures below describe the review snapshot; current R1/R2/R4 fixes are documented in verification.

## Decision and scope

Prioritize understanding people, rigorous analysis, appropriate and varied interaction, and reliable learning across sessions. Success means better outcomes on new conversations, not more tools, longer answers or more stored records. Security findings remain release gates for affected paths; they do not replace this product objective or prevent offline intelligence work.

The current system has substantial foundations: contextual turns, profiles, FTS5/vector/RRF retrieval, deterministic computation, persistent knowledge, cognitive assets and consolidation. It has not demonstrated the requested overall intelligence through a held-out evaluation. No numeric intelligence score is justified.

This assessment applies deep-study, deep-think and deep-learn-ai. Current source was checked after consulting existing ai-memory context; prior deployment claims are historical. Scope is the dirty working tree at base HEAD `9525030`. No external model calls, actual conversations, model training, model downloads or deployment checks were performed.

## Current capability and evidence

| Capability | Existing foundation | Gap to address |
|---|---|---|
| Understand people and ongoing tasks | Reply-aware threads, recent context, semantic turn assessment, image focus | The inspected thread state defaults to eight turns and a 20-minute TTL; the prompt uses 6–12 turns. A stable goal/constraints/evidence contract must complement recent messages. |
| Analyze | Reasoning tier, bounded ReAct, safe computation, cognitive lessons | Relevant evidence can be lost before generation. No held-out proof yet of better alternatives, counterexamples, uncertainty handling or transfer. |
| Interact naturally | Tone, preferred length, addressing, interests and feedback interpretation | Background profiles do not guarantee immediate understanding. Explicit current preferences must outrank inferred traits. Quality needs blinded human comparison. |
| Retrieve | BM25 + multilingual vectors + RRF; KB, Q&A, decisions, documents and image notes | Candidate filtering, source expansion, provenance and evidence packing need improvement. Retrieval hit count is not answer quality. |
| Learn | Persistent records, corrections, procedural assets, graph links and consolidation | Failure messages can become candidate knowledge; prompt inclusion can advance lifecycle; helpful feedback is not an independent transfer test. |

Source anchors: `src/ai/thread-tracker.ts:64`, `src/ai/prompt-builder.ts:89`, `src/ai/turn-assessment.ts:5`, `src/ai/member-profiler.ts:267`, `src/telegram/ai-query-pipeline.ts:783`, `src/ai/cognitive-compiler.ts:174`, `src/ai/memory-consolidator.ts:279`.

### RAG findings reproduced in this review

**R1 — Eligible evidence can lose all candidate slots to closed records.** `HybridRagIndex` selects the best eight vectors before validating source eligibility. An in-memory SQLite fixture with eight closed decisions scoring 1.0 and one open decision scoring 0.9 returned no hits. Making a top candidate open returned that candidate, confirming the fixture worked. The valid ninth item was never examined. This used real retrieval code and synthetic vectors, not an embedding-model quality test. Filter eligibility before top-k or continue until enough eligible candidates are found within a bounded budget. Raising a fixed top-k alone is not a complete solution. Source: `src/storage/hybrid-rag-index.ts:467`, `:535`; `src/storage/decisions-repo.ts:180`.

**R2 — Prompt assembly can discard source and applicability information.** Retrieval snippets are shortened to roughly 170–240 characters, formatted under about 1,050 characters, and clipped again to 950 by the prompt builder. Cognitive blocks are clipped to 1,100 characters after their assembler tries to preserve boundaries. A pure probe confirmed source/boundary markers beyond those final limits disappear. This proves information loss at those positions, not failure of every response. Source: `src/storage/hybrid-rag-index.ts:295`, `:589`, `:632`; `src/ai/prompt-builder.ts:164`, `:184`.

**R3 — Automatic follow-up rewriting remains heuristic.** `needsContextRewrite` returned false for a synthetic request to choose the second proposal while retaining the agreed budget. Inputs longer than 160 characters also bypass rewriting; only five recent turns enter the rewrite prompt. The main model may still resolve the reference from its own context, so this is a retrieval-path limitation, not a proven final-answer failure. Source: `src/ai/query-rewriter.ts:24`, `:73`; `src/telegram/ai-query-pipeline.ts:480`.

**R4 — Automatic evidence text has incomplete identity.** `formatHybridRagForPrompt` emits label/date/text, without the hit ID or document source reference. Those values exist elsewhere in storage/traces. Improve this route so the model can attribute a claim, expand its source and distinguish independent evidence from repeated summaries.

**R5 — Knowledge admission is not outcome-aware throughout.** The previous review reproduced compiler fallback converting a failed-retrieval message into candidate knowledge. Fixing this belongs within the intelligence initiative: contaminated memory can degrade future answers. Retain failures for diagnosis; do not present them as reusable factual knowledge.

### Focused verification

Executed:

```text
npm test -- tests/hybrid-rag.test.ts tests/rag-v4-docs-and-correction.test.ts tests/rag-v9-learning.test.ts tests/disentangled-threads-v6.test.ts tests/member-intelligence.test.ts tests/v13-cognitive-os.test.ts tests/turn-assessment.test.ts --maxWorkers=2
```

**32 passed, 3 failed, 35 tests across 7 files; runner duration 7.60 seconds.** Observed failure points:

- `tests/v13-cognitive-os.test.ts:210`: expects an old cognitive prompt heading.
- `tests/member-intelligence.test.ts:408`: expects denial as a display line with zero observations; current executor emits a structured denied observation.
- `tests/rag-v9-learning.test.ts:240`: expects `search_photos` to publish immediately; the current adapter delegates to retrieval-only `find_media`.

These failure points reflect contract drift. Update expectations while retaining access-denial, source-scope and no-unsolicited-publication assertions. Do not restore old side effects to satisfy tests. Later assertions in these failing tests were not reached and may reveal additional issues. The earlier 104/104 result covered a different suite and does not supersede this result. No production source changed during this assessment.

## User Scenarios & Testing

### P1-A — Understand an ongoing task and adapt to the person

1. After comparing two designs, the user chooses the second and adds a budget constraint. Resolve the actual option and retain the constraint without asking for already available information.
2. Two members discuss different topics. A reply follows its actual antecedent instead of the latest unrelated group message.
3. “I am tired; give me the short version” produces a brief supportive reply, preserving essential caveats without revealing an inferred personal profile.
4. A current explicit preference overrides an older inference. A one-off request does not automatically become a permanent preference.
5. Stop/pause messages prevent continuation of the previous task. Restart/TTL scenarios distinguish recovered context from genuinely missing context.

### P1-B — Analyze evidence and offer genuinely different approaches

1. A comparison uses the user's constraints, states assumptions, evaluates alternatives and identifies what would change the recommendation.
2. Incomplete or contradictory data produces a bounded conclusion and names the missing evidence instead of inventing an answer.
3. Brainstorming produces approaches differing in mechanism or trade-off, not paraphrases; later critique can combine or reject them.
4. Quantitative work uses available deterministic computation and preserves units, source dates and time windows.
5. A greeting remains a natural short exchange. No compulsory planning ritual or research call applies to every message.

### P1-C — Remember accurately and learn across situations

1. Facts retain source, scope and applicable time. Corrections supersede the relevant claim without replacing unrelated claims.
2. A corrected/retracted preference is honored by subsequent retrieval and applicable derived summaries.
3. Failed retrieval remains an operational event, not validated knowledge or a promoted procedure.
4. A lesson from case A improves a different held-out case B only when its assumptions fit. Correct non-use on a counterexample also counts as success.
5. Sarcasm, quotation, ambiguous praise and topical similarity do not automatically validate a lesson.
6. Private/group knowledge preserves scope. Shared-vault admission follows approved policy and provenance; removing names alone does not prove safe generalization.

## Proposed architecture and trade-offs

### Context and analysis

Reuse the current pipeline/provider. Carry a compact task context: objective, explicit constraints, participants and roles, selected source/artifact references, unresolved questions and verified previous results. These are inspectable state summaries, not private chain-of-thought logs.

Assemble known context before the existing model call. Let that call choose direct response, retrieval, computation, clarification or alternatives. Add a separate resolver/planner only if controlled evaluation shows an advantage. Persistent unfinished-task state is a separate schema decision, not a hidden part of a prompt refactor.

For complex analysis, supply evidence and output criteria; use a capable reasoning tier when needed. Preserve a reserved budget for verification and delivery. A stronger model cannot reconstruct evidence removed before generation.

### Interaction and useful diversity

Adapt depth, examples, pacing and form to casual exchange, explanation, exploration, critique, execution or supportive conversation. These are behavioral goals, not keyword-specific scripts or a required user menu. Keep a stable identity; prioritize explicit preferences, respect user control and avoid firm personality labels inferred from a few messages.

Use humor only when appropriate. Disagree with reasons when evidence warrants it. Minimize repetitive disclaimers, generic templates and unnecessary clarifying questions. Meaningful variety concerns alternative mechanisms and fitting expression, not random changes in facts or personality.

The OpenAI-compatible adapter uses `temperature:0.7` for every request (`src/ai/openai-chat-provider.ts:64`). Task-specific sampling is an experiment, not the primary intelligence fix. Verify provider support; maintain schema correctness and factual accuracy while testing creativity.

### Retrieval and evidence packing

Preserve original request, resolved entity roles, time range, source types and reply/artifact references. A rewritten query is a hypothesis for retrieval, not permission to change intent.

Keep FTS5/vector/RRF as baseline. Filter eligibility before selection; retrieve bounded candidates; deduplicate by underlying source; expand relevant original passages/reply chains; select evidence covering the question. Several copies of one source are not independent corroboration.

Pack complete evidence units with source identity, date, attribution, status and material conditions under one overall budget. Remove a lower-value unit rather than silently cutting a correction or failure boundary. Mark excerpts and retain uncertainty when evidence is insufficient.

Benchmark source expansion and packing before a reranker. Adopt another embedding model or ANN store only after quality/scale/latency justify it. Current vector search scans matching embeddings synchronously. For sizing only: 100,000 × 384 float32 dimensions is about 154 MB of raw vectors before overhead; this is not measured production usage or a migration recommendation.

### Knowledge organization and learning

Map logical memory categories to existing stores; do not create five new databases by default:

| Category | Purpose | Existing base | Admission rule |
|---|---|---|---|
| Working context | Current objective, constraints, unfinished work | Threads, focus, recent turns | Current state; short-lived unless recovery is needed |
| Episodic memory | What happened and its outcome | Interactions, transcripts, traces | Preserve attribution; history is not automatically factual authority |
| Semantic knowledge | Facts, definitions, documents, time-bound decisions | Knowledge items, chunks, domain data | Source, validity, conflict and scope |
| Procedural knowledge | Reusable method and its limits | Cognitive assets, DSL, lessons | Outcome plus transfer/counterexample evidence before promotion |
| Interaction preferences | Tone, length, addressing, interests | Member memory/profile, opt-out | Explicit preference wins; context and user control remain |

Lifecycle: capture → classify → candidate → evidence/conflict/scope checks → validate → promote → reevaluate/retire. Retrieval is not use; use is not success; praise is not universal validity.

Distill applicability, source/outcome evidence, a concise method, conditions, failure examples and revision relationships. Store decision/outcome summaries, not raw private reasoning. Reuse existing fields first. Any new persistence shape requires a separately approved migration.

Weekly consolidation should deduplicate and retire obsolete material while preserving source history and unresolved contradictions. Current global promotion after two helped events (`src/ai/memory-consolidator.ts:279`) needs a stronger transfer/provenance gate for this initiative. This is a proposed policy change, not one already applied.

### Model training and compute

Use structured output + retrieval + reliable feedback first; this stage requires **0 additional training GPU VRAM**. Retain existing local ONNX CPU inference. Live provider model capacity/cost, dataset quality, GPU memory and latency SLOs are not verified in this review.

Distinguish adaptation within a conversation, persistent external knowledge across sessions, and changing model weights. This initiative first improves the first two. Storing more lessons does not mean the model has been fine-tuned.

Consider LoRA/QLoRA only if stable interaction/format/reasoning errors persist on independent tasks after the right evidence and tools reach the model. Require supported model access, a clean dataset and compute budget. RAG remains suitable for changing facts. Preference training needs reliable preference pairs; RL needs a valid reward, not likes, verbosity or asset counts.

## Requirements

- **FR-001:** Resolve task references using message/source/artifact identity and preserve explicit constraints.
- **FR-002:** Adapt response style/depth to current intent and explicit preferences without sacrificing truth or scope.
- **FR-003:** Substantial analysis covers evidence, assumptions, alternatives, decisive trade-offs, failure conditions and next action; simple interactions remain simple.
- **FR-004:** Preserve eligibility, source identity and critical conditions through retrieval and prompt packing.
- **FR-005:** Retrieve accessible existing context before asking for it again; clarify material unresolved ambiguity.
- **FR-006:** Separate history, inferred facts, preferences, procedures and operational failures in admission/retrieval.
- **FR-007:** Support scoped corrections, supersession and user control using existing capabilities first.
- **FR-008:** Attribute learning to actual evidence/outcomes; failed/unknown work does not increase knowledge confidence.
- **FR-009:** Measure diversity by distinct relevant mechanisms/trade-offs, not randomness or length.
- **FR-010:** Retain sufficient provenance/outcome metadata to support conclusions without storing secrets or private chain-of-thought.
- **NFR-001:** Knowledge and preferences never grant permissions; executable role/scope controls remain mandatory.
- **NFR-002:** Preserve group/private boundaries, existing opt-out and consent behavior.
- **NFR-003:** Bound retrieval/model/action cost and measure queue time separately; support cancellation where available.
- **NFR-004:** New packages, model downloads, migrations, auth/policy changes and production changes require applicable approval.
- **NFR-005:** Preserve unrelated work; use focused modules and existing stores rather than a broad rewrite or a new agent framework.

## Evaluation and Success Criteria

Start an initial dataset of 120 independent task/conversation families: 80 development, 40 held-out. This expands the earlier 60-conversation proposal; neither dataset has been built/evaluated yet. Include all P1 scenarios, Vietnamese slang/no accents, ambiguity, conflicting sources, interleaved topics, tool failure and constrained creativity. Split by whole family/source/time; keep paraphrases and derived summaries together.

Freeze knowledge snapshots. For learning evaluation, teach on support/development cases, then test new queries/cases without ingesting their answers or labels. Compare memory disabled, current memory and proposed learning. Check positive transfer and correct non-use outside the lesson's boundary. Variants are not independent samples.

Measure context correctness; evidence recall/precision; factual groundedness; constraint satisfaction; analytical usefulness; appropriate interpersonal style; useful diversity; learning transfer; false-memory admission; correction/scope correctness; verified task completion; latency and tokens/cost per successful task.

Use blinded paired human comparison with a rubric and no reward for length. A secondary model may help triage, but human judgment and deterministic evidence decide critical cases. Report wins/ties/losses, sample size and uncertainty. Unit-test success is not an intelligence score.

Proposed gates — not achieved results:

- **SC-001:** All defined deterministic fixtures for eligibility, intact critical evidence, permissions, corrections and outcomes pass, including R1/R2.
- **SC-002:** Fault-injection failures/unknown outcomes do not become validated factual knowledge; legitimate evidence-based learning remains possible.
- **SC-003:** At least 90% correct reference/constraint resolution on the defined held-out contextual set, with per-category failures reported. Forty cases cannot certify production reliability.
- **SC-004:** At least 60% preference for the new version among non-tied blind comparisons, with no factual/scope regression; expand the sample when uncertainty prevents a decision.
- **SC-005:** Learning improves correct lesson use on unseen tasks relative to memory disabled without more misuse on counterexamples. Report effect size; zero/negative transfer blocks promotion.
- **SC-006:** Report p50/p95 and token/cost changes on the same baseline. Set absolute SLOs after measurement. A p95 regression over 20% requires explicit acceptance of its measured quality benefit.

## Delivery order — highest product priority throughout

1. **Baseline and first RAG improvement:** repair stale test contracts while preserving behavioral assertions; add R1/R2 regression cases; fix candidate eligibility and evidence packing. Begin with a small replay subset rather than waiting for a perfect dataset.
2. **Context and human interaction:** task-context summary, preference precedence, adaptive expression, reference-resolution and blind-comparison fixtures. Reuse the main generation call before a mandatory extra planner.
3. **Reliable learning:** outcome-aware admission, attribution, scoped corrections and transfer tests; review global promotion. Test useful learning as well as noise rejection.
4. **Measured upgrades:** compare source expansion, reranking and embedding/provider alternatives under the same conditions. Fine-tuning remains a later evidence-based decision.

The [system review](../../docs/architecture/2026-12-15-system-review.md) remains the release-gate reference for affected privileged/shared paths. It no longer describes the primary product investment order. Offline intelligence work can proceed within approved scope; DB/auth/publication policy changes stay separately reviewable.

## Diagnostic questions and first practice task

1. Can the assistant identify the source of a remembered fact and what would invalidate it?
2. Does “choose the second one” retain the option, budget and subject across unrelated messages?
3. Are three suggestions different mechanisms or only different wording?
4. Does a successful lesson transfer to a new problem and correctly decline a counterexample?
5. Can a user correct a preference without an older summary restoring it?

First paired exercise: teach one reusable design lesson in a synthetic conversation, interleave an unrelated speaker, ask for a constrained recommendation in another scenario, then present a counterexample. Compare memory off/current/proposed. Judge reference resolution, useful adaptation, evidence and appropriate non-use. This establishes a small transfer proof, not general intelligence.
