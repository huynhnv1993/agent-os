# Plan

Use the existing constitution and the reviewed design in docs/architecture/2026-12-14-contextual-agent-review.md. No clarification is required for the authorized vertical slice; broader held-out benchmarking remains a separately budgeted evaluation, not an invented production-readiness claim.

Add small modules for context merging, image preparation, capability discovery and scoped media resolution. Keep existing provider/tool interfaces compatible through additive typed fields. Reuse existing media tables and stable source-message filenames. Preserve old action handlers while labeling legacy results unknown unless a handler supplies explicit outcome evidence.

Verify contracts and multi-step integration with synthetic storage/network before rebuilding. Probe the real configured vision endpoint with a synthetic diagram. Deploy only after scoped verification; monitor the current service in this session without scheduling recurring work or posting test messages to Telegram.
