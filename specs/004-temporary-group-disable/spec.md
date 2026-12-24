# Feature Specification: Temporary Group Disable

**Status**: Authorized for implementation and deployment.

## User Scenarios & Testing
- Temporarily disable one identified Telegram group before rebuilding and restarting the bot.
- Other groups and owner DMs retain their current access policy.
- Re-enable by removing the ID from configuration and recreating the service; preserve existing data and job definitions.

## Requirements
- `DISABLED_GROUP_IDS` takes precedence over an empty or explicit allowlist. No group names or deployment IDs in source code.
- Discard Bot API updates and MTProto events before transcription, media processing, roster updates, or AI work.
- Skip scheduled jobs and group-specific backfill, profiling, embeddings, and consolidation.
- Keep the existing ReAct fixes and deploy only after scoped tests and build succeed.

## Success Criteria
- Tests verify early ingestion rejection, no transcript/AI side effects, background exclusion, job preservation, and unaffected allowed groups.
- The recreated container has the requested disabled ID, fresh compiled code, and healthy runtime status.
