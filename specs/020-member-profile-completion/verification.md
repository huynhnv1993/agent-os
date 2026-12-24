# Verification — member profile completion

Observed on 2026-12-15, Asia/Bangkok. Scope: member names, archive-backed communication profiles, missing-branch queueing and owner-facing execution receipts.

## Implementation and runtime

- `ArchiveMemberProfiles` uses exact sender ID and account/group scope, bounded input, structured output, verbatim evidence and source-revision validation. Derived profiles remain separate from bot RAG.
- The tree offers one-branch creation and all-missing-branches creation. Active requests are deduplicated by member and group; existing profiles are skipped.
- The worker image recorded in `deployment.json` is running and healthy. Its heartbeat advertises `analyze_archive_member` support.
- One admin listener was observed at `127.0.0.1:59009`, PID 10412. The final UI changes are served from `src/admin/web`; no additional listener or worker redeployment was needed.
- No package installation, schema migration, policy/configuration change or Git history mutation was performed during this continuation.

## Automated verification

- `npm run typecheck`: passed.
- `npm run build`: passed.
- Focused Vitest run: 7 files, 63 tests passed (`admin-member-profiles`, `admin-member-identity`, `admin-action-worker`, `admin-extraction-bulk-tree`, `admin-console`, `admin-profile-progress`, `admin-observability`).
- After the final missing-tone display correction, `admin-profile-progress.test.ts` passed all 3 tests. This adds one new case to the earlier set: 64 distinct passing tests across the scoped verification.
- `node --check src/admin/web/app.js` and `node --check src/admin/web/inspectors.js`: passed.
- `git diff --check`: no whitespace errors; existing CRLF/LF notices remain elsewhere in the dirty workspace. Untracked files are not covered by that Git check.

Coverage includes cross-member/group isolation, insufficient samples, opt-out, protected/disabled groups, unrelated senders, repeated bulk requests, fabricated quotes, source edits, worker capability checks, escaped receipt output, skipped inference and a valid profile without a tone observation.

## Real browser and provider evidence

- Opened Chrome at the fixed local URL. A reload established the local session; this is not a new cross-browser certification.
- Current Telegram names and usernames hydrated on the member list. A selected member's tree contained nine evidenced group branches.
- Clicked a single missing branch: the real worker/provider analyzed 3 messages and saved 5 source-backed observations. The browser refreshed the branch and displayed its new analysis count and expandable evidence.
- Clicked the all-missing control: seven remaining branches were submitted, while the two existing profiles were retained.
- Additional recorded outcomes at 21:58: one job analyzed 27 messages and saved 7 observations; another analyzed 40 messages and saved 6 observations. A branch with only one eligible message reported insufficient data and skipped the model call.
- Opened the four-step execution receipt in the browser: source reading, model invocation, evidence validation and persistence were visible with actual recorded counts.
- Reproduced and fixed disappearing receipts after tree refresh. A subsequent browser refresh of the tree retained the completion receipt.
- No console errors were returned for the reviewed page at the captured check. Default desktop viewport reviewed; a new mobile/cross-browser matrix was not run.

## Limits and remaining runtime work

At the observation cutoff, some submitted branch jobs were still queued/running; they were not reported as completed. The durable worker continues independently of the page. A completed job with insufficient data does not mean a communication profile was created. Additional profile jobs may also be submitted by the owner while the page is open.

The feature fills missing profiles from available eligible archive text, at most 40 messages and 12,000 characters per group. It requires at least three eligible messages and 100 characters. It does not pull missing history, infer current membership, merge accounts by username, or automatically admit profiles into bot RAG. Tree coverage remains bounded by collected data and its documented scan limits.

No full repository suite or new real Telegram outbound-message test was run for this scoped admin feature.
