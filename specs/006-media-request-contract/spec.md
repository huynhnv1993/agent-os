# Media request contract

Status: implemented, reviewed and deployed. See verification.md for evidence and limits. Builds on the incident and proposal in docs/architecture dated 2026-12-14.

## Requirements

- Interpret people and output intent through structured model arguments, never named-person branches or phrase regexes. Resolve references against the current chat's existing entity registry.
- Keep people depicted, uploaders, and output kind independent. Required subjects are eligibility conditions before ranking, not score boosts. Multiple requested subjects means all of them.
- Search returns candidates and metadata only. Missing tags are unknown evidence, not proof of absence. No unrelated filler to satisfy a limit.
- A selected source must belong to the current chat and current retrieval. A face output requires one uniquely confirmed target slot from the existing local engine; the uploader never establishes face identity.
- Validate, prepare, then publish with existing sandbox, consent and publishing gates. No send-count-only completion, no reply-link counted as an image.
- Preserve request context for corrections as bounded contextual data; require fresh retrieval in each turn. Prevent duplicate publication of the same source/output within a turn.
- Keep disabled groups disabled. No model switch, dependency installation, schema migration, or changes to biometric thresholds.
- Model assets must be prepared outside chat inference. Missing assets fail immediately with a specific readiness error; deployment checks include the actual model cache and an actual-engine replay.

## Acceptance

Synthetic integration fixtures cover subject/sender reversal, misleading captions, sender inclusion/exclusion, ambiguous references, stale/foreign candidates, older indexed photos, face versus original output, missing/ambiguous face evidence, consent, publish failure, duplicate sends and correction context. A small configured-model probe evaluates semantic arguments without posting messages. Operational health is reported separately from semantic correctness.

## Clarifications

“Face of a person, not their uploads” changes the semantic role; it does not imply excluding that uploader. Face requests without a uniquely resolved subject remain unresolved. Existing indexed tags are evidence for source retrieval, not sufficient evidence for selecting one face in a group photo. Unknown subjects can be investigated using history/load tools, but are not published as verified results.
