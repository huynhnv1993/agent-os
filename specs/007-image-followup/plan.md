# Plan and trade-offs

1. Reproduce missing published-image context in the real pipeline with synthetic media and a stubbed model.
2. Add a small application-owned artifact focus store and publication callback to existing action context. Populate it after successful sends, including consent callbacks, and supply provenance to the next model turn.
3. Keep explicit uploads/replies ahead of implicit focus. Check sandbox source before use. Distinguish prior retrieval constraints from follow-up editing in prompt instructions.
4. Permit constrained edits only of a matching verified focused output; keep fresh edit consent and record truthful outcomes.
5. Run focused regression suites, typecheck/build, configured-model probes and independent source review. Check image-provider capability with synthetic pixels.
6. Rebuild/recreate authorized deployment; verify deployed modules, health and disabled-group preservation. No automatic Telegram test messages.

Trade-off: bounded in-memory context avoids a new persistence schema. Restarts clear implicit focus. General semantic guidance and runtime artifact evidence improve target resolution without hardcoded language rules; finite model probes cannot prove all possible utterances.
