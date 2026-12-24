# Verification: Docker-managed admin console

Verified on 2026-12-16. The user explicitly requested rebuilding and deploying the container. The current service is `cuc-suc-bot`, Compose project `nifty-rutherford`, service `bot`. Admin URL: http://127.0.0.1:59009/.

## Implementation and checks

- Compose now enables the existing in-container admin console, binds it internally to `0.0.0.0:59009` and publishes only `127.0.0.1:59009:59009`. The existing `unless-stopped` restart policy remains. Shutdown allowance matches the previously deployed 180 seconds.
- The host entry point still defaults to loopback. Unsupported bind addresses fail before opening a socket or writing session state.
- The normal production Dockerfile now includes `/app/src/admin/web`.
- `npm run test -- tests/admin-console.test.ts tests/dynamic-workflows-integration.test.ts`: **30/30 passed** across two files. Tests cover real listening addresses/default/precedence, invalid configuration, sessions, direct navigation, Host/Origin checks and workflow HTTP integration.
- `npm run typecheck`, `npm run build`, `docker compose config --quiet` and scoped `git diff --check`: passed. No full suite was run.

## Release

- Image: `sha256:b0f7f3564a28c80983b33c9fa1b44bcb2fb103700c6fa9eb15280fe6ef1fa422`.
- Tag: `cuc-suc-agent-os:spec028-2026-12-16t03-09-20-511z`; also tagged `cuc-suc-agent-os:latest`, so the base Compose file now selects this release without the old override.
- Rollback: `cuc-suc-agent-os:rollback-spec028-2026-12-16t03-09-20-511z`.
- Previous `latest` was separately pinned before retagging.
- Build used the exact deployed Spec027 image plus the compiled console server and its source map. No dependency download or installation. Existing static assets and all unrelated deployed files were inherited. The normal full Dockerfile build was not run; its static-copy change applies to future clean builds.
- A network-disabled temporary container with isolated workspace passed real HTTP/static/session checks. No credentials, production data or external services were used in that probe.
- Compose recreated only `bot`. Configuration comparison confirmed the only environment changes were `ADMIN_CONSOLE_ENABLED`, `ADMIN_BIND_HOST`, and `ADMIN_PORT`; data/cache/credential mounts, user, command, entrypoint and restart policy matched.

Backup and staging directory: `workspace/.deployment-backups/spec028-2026-12-16T03-09-20-511Z/`. It contains release metadata, staged overlay build, original Compose, rollback override, probe data and lock-recovery evidence. Environment values were not captured in release reports.

## Runtime verification and recovery

The first post-deploy check found a pre-existing archive writer lock from 02:21 UTC, before the user's reboot/container start. Its former container no longer existed. The lock prevented MTProto startup even though heartbeat health was green. Recovery verified that only the current container shared the workspace and no host bot/observer was running, then moved exactly that orphan lock into the release backup. No archive data file was removed or rewritten.

After a controlled restart, MTProto connected successfully. The first readiness read occurred before the next 30-second heartbeat reflected that connection; the final read confirmed it. [deployment-check.json](deployment-check.json) records:

- Healthy, zero automatic restarts; same container ID and a changed start timestamp prove controlled restart recovery.
- Expected loopback-only published port and runtime configuration signature.
- **39/39** artifact hashes matched the prior release plus the two updated files.
- HTML and **14 static assets** returned HTTP 200; authenticated configuration read succeeded.
- Missing session / foreign Host / foreign Origin rejected with **401 / 421 / 403**; cross-site navigation did not receive a session cookie.
- Fresh bot and worker heartbeats, `group-workflows-v1`, model adapter ready, MTProto connected, no checked startup failure codes.
- No production workflow was triggered, no model test or test Telegram message was sent.

Chrome verification: renewed the browser session using the existing reload control after container restart. The dashboard then displayed **Tổng quan dữ liệu**, **MTProto đang kết nối**, and data for **34 groups**; the post-reload console error list was empty. The embedded browser was not used as successful UI evidence while it remained in its loading state. An independent authenticated overview request returned 200 in 9,370 ms; this may have joined an in-flight snapshot and is not a cold-start benchmark. The dashboard scans the Windows bind-mounted archive, so initial data loading can be noticeably slower than the static page.

## Operating limits and rollback

An actual Windows reboot was not performed. Docker Desktop must start for containers to run; enable its start-at-sign-in option if desired. `unless-stopped` does not revive a deliberately stopped container. Container restart renews the admin session, so reload an already-open browser tab. The healthcheck still measures bot heartbeat, so HTTP and MTProto checks remain necessary.

The orphan lock was recovered once; the application still fails closed on an existing writer lock. An abrupt shutdown may require another verified orphan-lock recovery. Never remove a lock solely because a PID looks stale: container PIDs can repeat.

To recheck without business writes: `node specs/028-docker-admin-console/verify-deployment.mjs --after-restart`.

Rollback, if explicitly requested, from the repository root:

```powershell
docker compose --project-directory . -p nifty-rutherford -f workspace/.deployment-backups/spec028-2026-12-16T03-09-20-511Z/original.compose.yml -f workspace/.deployment-backups/spec028-2026-12-16T03-09-20-511Z/rollback.compose.json up -d --no-deps --no-build --pull never --wait --wait-timeout 180 bot
```

This restores the old image and unpublished-port configuration; it does not roll back business data or reinstate the orphan lock. The base Compose and `latest` tag would still describe Spec028 unless separately restored. No rollback was necessary. No git commit/push was performed.
