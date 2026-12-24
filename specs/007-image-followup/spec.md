# Published image continuity

Status: context repair implemented, reviewed and deployed. Image-provider readiness remains blocked; see verification.md. Follows constitution and spec 006.

## Context and requirements

After a requested image is published, a follow-up transformation refers to that output unless the user selects another image or subject. The requester/beneficiary is not automatically the depicted person. Interpret intent semantically; no person IDs, aliases or phrase-specific routing in implementation.

- Keep bounded, expiring artifact focus per chat, Telegram topic and requester. Record only successful delivery, including delayed consent completion. Never reuse publication consent as edit consent.
- A new upload or explicit reply takes precedence. Missing focused files must not silently substitute an unrelated historical photo.
- Preserve the generated crop itself as edit source, rather than rediscovering its original group image. Successful edits become the next focus; failure keeps the previous focus.
- Older delayed operations must not replace a newer explicit selection. Focus is context, not a command: explicit target changes remain available through retrieval.
- Preserve constrained retrieval guards, sandbox checks, publishing permissions, disabled groups and biometric thresholds. No dependencies, schema migrations or model switch.

## Clarifications

Recipient wording describes who benefits from an operation; it does not alone establish who appears in the picture. Model probes use synthetic names and images. Operational provider readiness is tested separately from semantic correctness. In-memory focus expires after 30 minutes and is lost on restart; explicit image replies remain usable after restart.

## Acceptance

Tests cover publication to follow-up edit, delayed approval, failed sends, edited-output chaining, scope isolation, expiry, stale callbacks and explicit replacements. A configured-model probe checks target preservation and explicit subject changes without Telegram delivery. A synthetic provider probe must demonstrate an actual edited output before claiming runtime readiness.
