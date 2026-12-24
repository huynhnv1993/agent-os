# Incident analysis: requested face photo, returned original group photos

**Mốc hiện hành — đợt 14:** D1/D2/D3 đã duyệt và triển khai cục bộ: provider policy, metadata/reply evidence, versioned provenance, durable receipts và sync coverage. **195/195 scoped tests**, typecheck/build PASS; model smoke **24/24 lượt trong 75.955 giây**, chờ human blind review. Vẫn **22/33 task**, 11 mở; bot dừng, chưa migration production/deploy. [Kết quả và phần còn lại](../../specs/012-intelligence-and-learning/code-wave14.md).

**Theo dõi đợt 13 — 15/12:** [Context freshness, source accounting và DNS pinning](../../specs/012-intelligence-and-learning/code-wave13.md); **22/33 task hoàn tất cục bộ, 11 task mở.** [Các quyết định tiếp theo](../../specs/012-intelligence-and-learning/pending-decisions.md). Các mốc phía dưới là lịch sử.

**Theo dõi đợt 12 — 15/12:** [Kế hoạch còn lại](../../specs/012-intelligence-and-learning/remaining-plan.md), [quyền ghi và kho tri thức](../../specs/012-intelligence-and-learning/code-wave12.md): **21/33 task**, 214/214 scoped tests, typecheck/build đạt. Mười hai task và model/human gates còn mở; các mốc dưới đây là lịch sử.

**Wave 11 follow-through:** [Media path containment and regression evidence](../../specs/012-intelligence-and-learning/code-wave11.md). Canonical internal aliases are blocked; artifact lineage/restart acceptance remains open.

Status at investigation time: root cause reproduced; diagnosis only. Application code, configuration and running container were not changed during that investigation.

**Follow-through and consolidation — 2026-12-15:** the subsequent [Spec 006 verification](../../specs/006-media-request-contract/verification.md) documents subject/sender filtering and retrieval/publication separation; [Spec 007 verification](../../specs/007-image-followup/verification.md) documents published-image context. The findings below describe the original incident, not a claim that every original defect remains unfixed. Remaining capability/artifact/restart work is tracked in WP-05 of the [current upgrade plan](../../specs/012-intelligence-and-learning/plan.md); context and outcome gates are WP-03/WP-07. See the [consolidated report](2026-12-15-system-review.md) for the highest-priority intelligence and learning roadmap and current evidence limits.

## Observed execution

The three requests occurred at 12:38–12:39 on 2026-12-14 (UTC+7). Each turn executed `find_media`, `search_history`, `load_media`, `discover_tools`, then ultimately `search_photos`. Ordering of the earlier retrieval operations varied. Metrics report successful history lookup and image loading; `search_photos` remains an unknown legacy outcome. None of these three turns executed `crop_face`.

Automatic RAG supplied zero, four and zero recorded hit IDs respectively. This does not mean historical retrieval was absent: explicit `search_history` ran successfully in all three turns. The second turn already had the `image_edit` group, so missing crop capability in the initial router is insufficient to explain the failure.

Audit queries already contained “ảnh chân dung” or “khuôn mặt”. The second query explicitly contained “không phải ảnh do Nhật đăng”. Nevertheless the search tool published three original photographs each time.

## Deterministic reproduction

Executed the existing built `MediaMemoryStore.searchPhotos` and `EntityGraphStore.expandQueryWithEntities` against a SQLite connection opened with `readOnly: true`. Lazy database initialization was bypassed by supplying that existing handle. No Telegram API or model calls were made.

Replaying the three audited query strings reproduced the same message-ID ordering as the reported outputs:

| Audit time, UTC+7 | Returned message IDs | Index records identifying the requested member |
| --- | --- | --- |
| 12:38:16 | 576, 572, 588 | 576 only |
| 12:38:59 | 576, 572, 568 | 576 only |
| 12:39:45 | 576, 568, 572 | 576 only |

The existing index describes message 576 as a ten-person photograph with the requested member tagged. Messages 568, 572 and 588 have other member tags. These statements describe stored metadata; this investigation did not independently identify anyone from image pixels.

## Causes

1. **Required subject identity is only a ranking signal.** `src/storage/media-memory.ts:296` rejects an image without a matching member only when its text-match score is also zero. A text hit therefore bypasses the requested-person constraint. The correct image ranks first, while unrelated images fill the remaining result slots.
2. **Semantic roles and negation collapse into bag-of-words search.** The FTS expression joins the first ten normalized tokens with OR (`media-memory.ts:34`). Text indexed for searching mixes caption, scene summary, member tags and sender name (`media-memory.ts:120`). Query expansion resolves all named people without preserving whether each is the subject or sender. The first audited query consequently resolves both Huỳnh and Nhật as matching members. The second query's negation is not a structural exclusion.
3. **Search publishes before validating the requested output.** `photo-search-action.ts:54` retrieves candidates, then lines 79/94 send original photographs directly. This tool has no face-crop output mode. Its final message reports a send count, not whether the requested face was delivered.
4. **Legacy completion closes the loop prematurely.** The handler writes user-facing `lines`, but no structured observation. When that is the only final action, `ai-query-pipeline.ts:854–884` exits without a new model round that could inspect the result or request a crop. Cross-turn corrections repeat the same route; per-turn duplicate suppression does not solve this.
5. **The new generic retrieval contract is incomplete for people.** `find_media` currently accepts only free-text query and limit. It does not expose separate subject/sender constraints or structured member/face metadata in its candidate output. The model falls back to the old publishing tool. Existing crop guidance emphasizes attached images, while old-photo guidance favors `search_photos`.

## Corrective design

Preserve a typed request with independently resolved subject, sender constraint and desired output. Resolve names dynamically through the existing entity registry; do not add a condition for this specific person or phrase. An explicit subject requirement must filter candidates before relevance ranking. Sender identity must not substitute for subject identity.

Separate candidate retrieval from publication. Return artifact/source IDs and structured evidence to the orchestrator. For a requested face image, select an appropriate source, resolve the target using the existing supported identity evidence, crop if needed, honor existing consent/publishing rules, and publish only the resulting requested artifact. Ambiguous or unsupported matches must remain unresolved rather than selecting an unrelated face or filling a fixed quota.

Return typed outcomes from both old-photo search/publication and face-crop actions. Completion should verify the requested artifact kind and subject, not merely the number of successful Telegram sends. Retain evidence across corrections so “the face, not their uploads” updates the request constraint.

Required regression coverage: sender differs from subject; caption mentions another person; explicit negation; a group photo containing the target; multiple candidates without sufficient evidence; and a correction after a wrong result. Existing 60 passing tests covered contextual retrieval/annotation and infrastructure safeguards, not these person-specific retrieval semantics.

## Evidence limits

Turn traces and metrics store tool names/statuses, not complete arguments or loaded artifact IDs. The replay used audited query text with the normal entity expansion; optional model-supplied `members` arguments are not preserved. The exact matching output ordering plus the predicate above establishes the retrieval defect, but does not establish which image pixels the model inspected. No claim is made that a fix has been implemented or deployed by this analysis.
