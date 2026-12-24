# Implementation Plan: Admin group directory

## Summary
Show the owner directory before cross-group counters finish. Keep overview compatible with current consumers and keep the chat picker separate.

## Technical Context
One live sample returned 34 scopes from both endpoints. Overview took 23,210 ms and the chat picker took 825 ms. Most views awaited overview. Each group read up to 2,000 media records in series.

## Constitution Check
Reuse the owner session, allowlist, exclusions and sandbox. No new writers, schemas, dependencies or publishing behavior.

## Project Structure
ConsoleData enumerates both reads. The server serves GET /api/groups. The existing browser controller fetches counters independently. Reuse Chrome and Vitest fixtures.

## Component Design & Contracts
Return at, runtime, excluded, issues and groups with key, chatId, account, title and archived. Read metadata without listing messages or opening a database. Reuse discovery for overview and preserve its ordering by count. Read media records in bounded batches. Update only the active view and matching scope. Maintain row order and focus. Require matching statistics for bulk actions.

## Verification Plan
Hold and release statistics in a synthetic browser, including a failed response and refresh. Exercise permissions and partial data with file fixtures. Run scoped tests, typecheck, build, desktop and mobile checks. Verify a Docker candidate with synthetic data and no network. Separate service rollout from local build evidence.

## Bulk progress and confirmation
The console requests a compact progress response. Rank scopes by the number of numeric message directories with the same stable ordering as overview. Skip message bodies, media, indices and databases for this read. Leave the original response available to existing clients. Recheck the selected group keys against a fresh ranking before a confirmed write, even while overview is cached. On a conflict discard stale totals so recovery does not repeat the conflict.

Track a directory refresh failure independently of statistics. Surface a single recovery action above the bulk controls. Refresh the visible job receipts by scope and request ID, keeping disclosure nodes in place. Test delayed success after failed refresh, current and historical steps, duplicate titles, retry and mobile focus in Chrome.

Reuse the existing action-status formatter with one request-local snapshot of requests, results and worker heartbeat. Keep per-group scope checks and avoid sharing that snapshot across writes. Stop reading further groups when the HTTP client disconnects. The browser cancels its pending bulk read on close or navigation. Carry the ordered overview keys (up to 100) with a confirmed bulk action. Compare the target set with the server selection before queuing any work. Existing callers without expected keys retain the server-side selection. Keep the directory filter in this tab only.

Use one recovery area for incomplete directories and progress. A partial progress response invalidates the selected scope until a successful directory refresh and matching totals. A temporary failure of the log read alone leaves the last receipts visible with their own read-only retry. A 401 takes priority over delayed results. Cancel obsolete per-group reads when the group changes. Keep submission feedback separate from receipt updates.

Validate confirmed keys against a fresh directory ranking before any expensive cold overview. Retain the full overview completeness check for valid requests, then recheck the ranking after any long wait. Measure the cost of a conflict independently. Avoid retaining a partial overview after a read failure.
