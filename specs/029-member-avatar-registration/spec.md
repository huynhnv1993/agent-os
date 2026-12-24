# Feature Specification: Member avatars and registration status

**Status**: Deployed; live avatar and performance limitations recorded in verification.md

## User Scenarios & Testing
- P1: A permitted member's Telegram avatar appears even when Bot API returns no profile photo, if the already-connected account can view it.
- P1: Opening a member list with more than four avatars queues the remaining reads instead of treating concurrency as an absent photo.
- P1: A member with an existing face registration sees its stored sample count and latest registration time in the member list and tree.

## Requirements
- Preserve owner-selected avatar precedence, exact Telegram ID, group/account scope, sender evidence, deletion/protected-source checks and opt-outs.
- Reuse the bot's existing MTProto connection. Do not create a second Telegram session or change privacy settings.
- Prefer authorized account profile photos, then Bot API. Bound concurrency, queued requests, bytes, cache and operation time. Never expose credentials, remote token URLs or access hashes.
- Read face registration metadata in SQLite read-only mode. Never read or return embeddings, create schema, register a face, match an image or infer identity.
- Distinguish no registration from unreadable registration data. Registration records do not supply an avatar image or prove current recognition capability.
- User approval includes implementation, image build and deployment. Preserve unrelated working-tree changes and the existing runtime configuration/data.

## Clarifications
The approved scope is avatar retrieval, queue handling and visibility of existing registration records. It does not merge new biography claims or change face recognition behavior. The host-only console retains Bot API fallback when no account adapter is available.

## Success Criteria
Focused tests prove queue completion beyond four users, fallback, byte validation, source/ID checks, opt-out denial and metadata-only responses. Build/typecheck pass. Isolated runtime import/probe passes. The deployed service remains healthy; the requested group is verified through authenticated HTTP and Chrome, without sending messages or registering new biometric data.
