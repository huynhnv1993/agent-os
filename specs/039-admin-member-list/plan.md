# Implementation Plan: Xem sớm danh sách thành viên

## Summary
Reuse the authorized evidence reader twice only when the first 64 messages do not cover the group. Retain its proof checks and exact sender IDs.

## Technical Context
The 037 Chrome overlay measured about 52 seconds between the chat picker and members responses on the live 035 API. The default scan reads up to 5,000 messages in batches of 16. Browser time also includes navigation and network.

## Constitution Check
Keep existing policies, opt-outs, deletion checks and sandbox resolution. Retain transport permissions, Telegram publishing, database layout and bot configuration.

## Project Structure
Extend ConsoleData.members and ArchiveMemberReader.scan with an optional signal and fixed preview budget. Use the existing GET route and admin browser modules. Include the reader in the narrowed candidate image and retain the deployed avatar adapter.

## Component Design & Contracts
Use GET /api/members?group=…&preview=1 with the existing after cursor. Only a truncated preview sets preview=true and suppresses pagination. Show only archive-backed senders in that preview so name lookup has evidence. A completed short scan uses normal results. Keep the default API shape. Drop superseded reads between batches and avoid holding a database connection through the long scan.

Reconcile the final list by user ID inside the same generation. Update counts, profile details and registration, keeping open disclosures, controls and current name. Retain the filter node even when no partial results match. Remove records that leave the page. Use a separate retry for transient read failures.

Propagate cancellation from the list and its open cross-group profile tree to the initial sender proof, account enumeration and each batch of at most 16 messages. Only the read-only HTTP requests use this signal. Background profile actions run as before. Show the current face registration in both the open tree and its parent row without replacing focused controls. A late deep link to a sender must not take the cursor from the filter.

## Verification Plan
Use HTTP and data fixtures, held browser responses, the existing regression selection, Docker hashes and offline timing. Keep deployment separate.

## Follow-up after Chrome and file-read probes
An isolated 69-message group with a silent collector caused 138 more message reads when loading just that account's name and photo. Use its existing scoped account proof, with normal opt-out checks, when no source is specified. For archived senders carry the exact message through the row, name, thumbnail and viewer. Validate supplied evidence before and after the remote lookup. Keep default resolution for direct callers without a locator. Avoid persisting scan results or missing-member decisions.

Use per-row name states for the list and a single bounded queue per active view. Reconcile by ID and source when the full page arrives. The filter must observe each reply individually and must not claim a final miss while matching is still possible. Keep the input, selection and active photo stable. Retry only failed lookups. Exercise delayed name, deferred sender link, failed request and revoked access in an isolated browser.
