# Engineering plan and review

## What already exists

Reuse ConsoleData authorization/retrieval, ArchiveExtraction source eligibility, lexical archive RAG, bot RAG (including image notes/document chunks), configured WorkflowModel-compatible provider, EgressSanitizer, parseAiEnvelope, owner cookies/origin checks and existing admin styling.

## Architecture

Browser scope/conversation -> authenticated chat request -> bounded in-memory run
  -> scoped RAG + bounded eligible archive/media fallback -> cited evidence
  -> configured model with empty allowedActions -> validate answer/sources -> admin result

There is no edge from this flow to the Telegram publisher, action executor or workflow mutation queue.

Use two focused modules: evidence reader and chat service. Add a small fast group-list method to ConsoleData. Wire the service/model through existing admin startup. Keep UI in a dedicated module and stylesheet. Reuse browser/module state for the current scope's conversation. An async run with polling avoids keeping a long retrieval/model request open and exposes progress/cancel behavior. Hold model concurrency until upstream settles even if a caller cancels.

## Bounds and failure modes

- At most 100 group scopes, up to four retrieval workers, 30 recent messages per group in all-group mode or 150 for a single group and twelve final citations / 14k context characters. Indexed sources preserve their existing bounds. Report every partial path.
- Two active chat runs, bounded temporary run/session maps, one active run per conversation and request-ID deduplication.
- One model generation per turn; cancellation/timeouts discard late output. Provider errors are sanitized and visible.
- A group or source revoked while generating invalidates output. Recheck sources before output and on completed-run reads. Prior answers are not reused as factual evidence.
- Media metadata is labeled; no raw binary is silently sent to the provider.
- Test authorization, no-bot data, all-group scope, citation integrity, model action rejection, cancellation, replay, empty results, scope changes and UI escaping.

## NOT in scope

Telegram publication is explicitly forbidden. New embeddings/OCR/transcription, persistent conversation storage, package installs and unrelated archive-performance refactoring are deferred because they are separate data-preparation or persistence changes.

## Review summary

Scope accepted: narrow chat service plus existing retrieval/model infrastructure. Architecture risk is accidental publication; resolved through capability separation. Data-quality risks are incomplete indexes and unprocessed media; resolved through labeled fallback and coverage. Performance risk is all-group disk I/O; resolved through bounds, progress and cancellation. Tests target these failure modes. No new framework or package is needed. No unresolved design decision requires user input.

## Live feedback

Keep the question readable against the dark theme. Update the current turn in place without resetting opened sources or coverage on polling. Show elapsed time, the current stage and validated extracts while generation is pending. On completion, cancellation, invalidation or scope switch discard any preview. Verify that expanded details retain their DOM identity over two polls in Chrome.
