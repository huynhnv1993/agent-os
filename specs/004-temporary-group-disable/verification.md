# Verification: Temporary Group Disable

## Automated checks

- `npm run typecheck`: passed.
- `npm run build`: passed.
- `git diff --check`: passed before deployment.
- Focused Vitest run: **49 tests passed across 8 files**: `disabled-groups`, `admin-guard`, `job-scheduler`, `group-observer`, `e2e-ai-pipeline`, `action-authorization`, `openai-chat-provider`, and `v17-docker-sync-media`.

The six group-disable cases cover denylist precedence over allowlists and owner privileges, early Bot API rejection with no AI/reply/transcript, MTProto rejection before sender lookup, background discovery exclusion with preserved data, and scheduled-job preservation and restoration. Tests use synthetic IDs and temporary storage. The initial fixture failure was reproduced and fixed by passing object rows to Vitest `it.each`, preserving the allowlist array as one argument.

## Operational verification

The requested ID was placed in the ignored `.env.docker` before rebuilding; no deployment ID or group name was introduced into application source. Before startup, a SHA-256 baseline captured all 27 files (2,886,124 bytes) under the disabled group's storage directory.

Deployed on 2026-12-12 at 20:10:30 Asia/Bangkok (13:10:30 UTC). Docker Compose's builder selection reported a context error, so the same Dockerfile was built successfully using `docker build -t cuc-suc-agent-os:latest .`. Recreated with `docker compose up -d --force-recreate --no-build --wait --wait-timeout 120 bot`; the command completed successfully.

- Running image: `sha256:7445f9cd9d640245d20af498dbee365f3f090bd2daf3221da8c4f314d35cb65a`.
- Container: `running`, health `healthy`, restart count `0`.
- In-container configuration contains the requested disabled ID. AdminGuard denies every disabled ID, and `GroupMemoryDb.listKnownGroupIds()` excludes every disabled ID; three other storage scopes remain active.
- Fresh watchdog heartbeat verified after startup (under six seconds old at probe).
- SHA-256 comparison of 16 relevant compiled files against the local build: zero mismatches, including the ReAct repair and group-disable changes.
- All 27 disabled-group files match the pre-startup baseline; zero changed, missing, or added files at verification.
- Startup logs confirm disabled-group configuration, active Telegram polling, profiling and embedding catch-up across the three remaining scopes, zero fatal startup errors, and zero startup catch-up warnings.

No test messages have been sent to Telegram. The file comparison is a bounded post-startup observation, not a continuous-monitoring guarantee. Automated ingress tests supply the direct message-rejection evidence.

## Re-enable

Remove the group's ID from `DISABLED_GROUP_IDS` in `.env.docker`, retaining any other disabled IDs, then recreate the bot service with `docker compose up -d --force-recreate --no-build bot`. Configuration is read at startup. No source edit or image rebuild is needed to change the list after this deployment.

## Scope

Telegram connections remain active for other groups. Updates from disabled chats are discarded at ingress; this is an application processing policy, not leaving the group or removing the observer account from Telegram. Existing stored history and scheduled-job definitions are preserved.
