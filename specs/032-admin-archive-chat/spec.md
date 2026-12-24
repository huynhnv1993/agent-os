# Feature Specification: Chat với kho dữ liệu trong admin

**Feature Directory**: `specs/032-admin-archive-chat`
**Status**: Approved for implementation by the owner's feature request.

## User Scenarios & Testing

- P1: Owner opens Chat kho dữ liệu, selects a group, asks a question and receives an answer based on that group's stored messages, extracted knowledge and media evidence, with inspectable citations. No Telegram message is sent.
- P1: Owner selects all permitted groups and receives a cross-group answer whose sources identify each group. Restricted groups and opted-out/deleted sources are excluded.
- P2: Owner asks a follow-up in the same scope. Switching scope uses a separate conversation. Starting a new conversation clears the visible discussion for that scope.
- P2: Owner sees retrieval/generation progress, can stop waiting, and receives clear feedback for missing evidence, unavailable model, partial coverage or timeout. A repeated submission must not duplicate the same model run.

## Requirements

- FR-001: Provide a dedicated admin chat area with one-group and all-permitted-groups scopes.
- FR-002: Ground answers in stored evidence and show source group, message/reference and excerpt.
- FR-003: Include available media captions, filenames and previously extracted text/descriptions. Distinguish these from raw media contents that have not been analyzed; never claim to have watched/read an unprocessed file.
- FR-004: Support follow-up questions within the selected scope and explicitly report incomplete search coverage.
- FR-005: Return results exclusively in admin. Never publish Telegram messages, register faces, execute model actions, change archives, analyze profiles or start index/download jobs from chat.
- NFR-001: Reuse the existing owner session and origin protections. Restrict retrieval and source access to the permitted account/group scope and current source eligibility.
- NFR-002: Bound retrieval, context, model concurrency, session retention and execution duration. Display progress and cancellation state.
- NFR-003: Treat archive text, model output and questions as untrusted. Escape rendered text, sanitize model input/output, reject action envelopes and unsupported citations.

## Success Criteria

- SC-001: A stored fixture fact is answered with its matching source in one-group and all-group chat.
- SC-002: Tests prove excluded sources never reach generation and no publishing/execution capability is provided.
- SC-003: A browser user completes a question and follow-up, changes scope and sees separate conversation state.
- SC-004: Empty results and provider failure have clear visible outcomes; duplicate submissions invoke generation once.

## Assumptions and limits

Use the configured AI provider and existing data permissions. Conversation state is temporary, not durable across server/browser restart. This feature searches stored media evidence; new OCR, transcription or vision processing is a separate data-preparation operation. All-group search has a documented bound and must disclose skipped groups or partial sources. Existing mute settings remain unchanged.
