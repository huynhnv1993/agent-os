# Verification: member avatars and registration status

## Implementation

The existing in-process MTProto observer supplies permitted profile photos through exact account, group, sender and Telegram user IDs. Owner-confirmed image selection retains priority; Bot API remains the fallback. The reader now queues work beyond four simultaneous operations, deduplicates scoped requests, bounds pending work and image bytes, and distinguishes temporary failure from an absent photo. Console authorization, opt-out and source deletion are checked after the asynchronous download.

Member list and tree projections query only user ID, sample count and latest registration timestamp from the existing face database with SQLite read-only/query-only settings. No embedding is selected. Missing and unreadable stores have distinct states. This change does not register or recognize faces and does not generate an avatar from registration data.

## Local verification

- `npm run typecheck` and `npm run build`: passed.
- Six focused test files exercised 63 distinct tests: avatar queue/adapter, registration, console, archive extraction/tree, message senders and account archive source.
- The first parallel run passed 61/63: an old mock expected the pre-change argument shape, and an existing archive fixture exceeded its 5-second limit under concurrent filesystem work. After correcting the mock, the two affected files passed sequentially (20/20). All 63 distinct tests have passing evidence; this is not a claim that the initial run was green.
- New coverage includes queue completion/deduplication/overflow, account fallback, Bot API rate limiting, byte checks, exact account/sender/group validation, protected sources, cancellation checks, metadata-only reads, missing/corrupt stores, opt-outs and source deletion during an avatar request.
- Source review checked the actual installed GramJS download signature and progress callback, console startup call sites, registration consumers and the deployed-baseline diff. No separate review agent or full test suite was run.

## Isolated image probe

The candidate inherits the exact running Spec028 image and overlays 17 explicitly listed files. Build used local dependencies and no network. A temporary container with `--network none`, read-only image filesystem and a synthetic tmpfs workspace passed eight image responses, registration in list/tree, session denial (401), foreign-origin denial (403), UI asset and runtime import checks. The injected avatar source was synthetic; this probe alone does not prove Telegram availability.

The working tree contains pre-existing unfinished changes. In particular, archive daily/undated counts had been excluded from the deployed release. The new release preserves that decision: only a staged copy of `archive-members.ts` omits those lines. An assertion compares the generated reader against the running baseline and allows only the new source-message lookup. The staged source and source map are retained in the release backup; the user's source file is unchanged.

## Deployment record

Release: `cuc-suc-agent-os:spec029-2026-12-16t06-41-56-670z`, also tagged `latest`; image `sha256:2c8b18b7775e3c25948cf4e7043e97639a97e1dfc71073d9316cd9cd416fe7ef`. Rollback: `cuc-suc-agent-os:rollback-spec029-2026-12-16t06-41-56-670z`. Backup: `workspace/.deployment-backups/spec029-2026-12-16T06-41-56-670Z/`.

The final deployment check passed: healthy container, zero automatic restarts, 49 expected artifact hashes, unchanged runtime configuration, loopback-only port 59009, fresh bot/worker heartbeats, MTProto connected, and no checked startup failure codes since the controlled restart. See `deployment-check.json`.

The first recreation found a writer lock owned by the now-removed Spec028 container. Recovery checks proved that its container no longer existed, no other running container mounted the workspace for writing, and no host bot/observer was running. A generic process check initially matched the unrelated Context7 MCP service; its exact entry script was inspected and excluded. The unchanged orphan lock was moved into the release backup, not deleted, before a controlled restart. Archive records were not modified by recovery.

This is an operational recovery, not an automatic stale-lock fix. Collector shutdown/lock recovery remains a separate lifecycle limitation; an unexpected stop can require another verified recovery. Do not discard locks based only on a repeated container PID.

## Live HTTP and Chrome evidence

Authenticated member-list HTTP returned 200 with 13 members. Assertions confirmed the requested member's existing registration: one sample, timestamp `2026-12-10T08:07:57.502Z`. The initial full overview request and later cross-group tree request exceeded the probe's 120-second deadline. Browser overview eventually loaded. Tree registration passed the isolated runtime and local tests, but a real-data tree response was not verified.

The probe was narrowed to avoid repeating full archive scans. Eight concurrent real avatar requests completed in 3.37–6.29 seconds: four HTTP 200 images, three HTTP 404 unavailable photos, and one HTTP 503 temporary failure. The requested member returned JPEG, 8,838 bytes, HTTP 200. See `live-check.json`; null registration fields in that report mean the final invocation used `--avatars-only`, not that the registration disappeared.

Chrome displayed the selected group, 13 members and the requested registration label: `Đã đăng ký khuôn mặt · 1 mẫu · 15:07 10/12/26`. Read-only DOM checks confirmed that this avatar finished decoding at natural width 160 pixels. Across the visible list, 7/13 avatars decoded and 6 remained unavailable; do not claim complete group-avatar recovery. In particular, the account/Bot API sources still did not return images for two of the originally reported members. The exact Telegram-side reason was not established by this verification.

The existing archive views remain slow on the Windows bind mount and can show a loading placeholder for a prolonged period. This release did not redesign archive scanning. The browser tab was left on the requested group's member page. Verification did not send test messages, request a new face enrollment, or invoke a model test; ordinary background bot activity continued.

## Recheck and rollback

From the repository root, run `node specs/029-member-avatar-registration/verify-deployment.mjs --live` for configuration/hash/health checks and read-only HTTP checks of the requested group. It does not submit a production workflow or enroll biometric data.

The release backup contains `original.compose.yml` and `rollback.compose.json`. To restore the pinned baseline, use those two files with `docker compose --project-directory . -p nifty-rutherford -f <original.compose.yml> -f <rollback.compose.json> up -d --no-deps --no-build --pull never --wait --wait-timeout 180 bot`. This restores application files, not business data. Retag `latest` to the rollback image if making that selection permanent. No git commit or push was performed.
