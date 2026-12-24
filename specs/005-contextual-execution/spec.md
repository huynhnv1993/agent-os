# Feature Specification: Contextual Execution

**Status**: Implemented, verified, deployed, and monitored on 2026-12-14. See verification.md for evidence and limits.

## User Scenarios & Testing
- Continue an earlier requested task using relevant conversation even when the new message has no tool keywords.
- Find an old image, resolve the existing local file or download its source, supply real pixels to the provider, and perform the requested operation.
- Discover additional tools without granting additional user permissions.
- Stop on bounded execution limits and report observed results without claiming unverified completion.

## Requirements
- Preserve adjacent conversation alongside semantic-thread context.
- Read-only history/media discovery remains available independent of keyword heuristics.
- Media lookup and loading do not publish messages; artifact IDs resolve inside the requesting chat.
- Remote image inference receives bounded image bytes; unsupported adapters must not silently discard images.
- Keep explicit memory authorization, existing publishing/RBAC rules, and disabled-group exclusions.
- Record attempted operations separately from explicitly verified outcomes. Unknown feedback is neutral.
- No new packages, database schema changes, or incident-specific strings/IDs in application code.

## Success Criteria
- Focused integration tests cover context continuity, discovery, old-image resolution, image payload, denied/cross-chat access, and bounded loops.
- Synthetic live vision probe verifies configured endpoint compatibility without Telegram posts.
- Rebuilt service is healthy; monitoring records startup/error/restart state and disabled-group data integrity.
