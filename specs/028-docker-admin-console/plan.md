# Implementation Plan: Docker-managed admin console

## Summary
Windows browser -> host 127.0.0.1:59009 -> Docker published port -> container 0.0.0.0:59009 -> existing owner console and workspace. Reuse Docker's restart policy; no second bot, service, supervisor or package.

## Technical Context
The deployed Spec027 bot already starts the console, but Compose publishes no ports and the HTTP listener binds container loopback. The production Dockerfile also omits `src/admin/web`, although previous release images include it. The working tree has unrelated changes; a bounded release must preserve the exact currently deployed image and replace only the compiled console module and source map.

## Constitution Check
No auth, schema, Telegram, model, sandbox or credential behavior changes. Host publication is loopback-only. The wider bind is explicit inside Compose; the host launcher remains loopback by default. Existing same-origin and session gates remain authoritative.

## Project Structure
- `docker-compose.yml`: port mapping and admin environment; preserve live shutdown allowance.
- `Dockerfile`: include static assets in the normal runtime image.
- `src/admin/console-server.ts`: validated bind setting, unchanged browser URL.
- `tests/admin-console.test.ts`: real listener startup and request-boundary regressions.
- `README.md`: Docker-first startup and restart limits.

## Component Design & Contracts
`ADMIN_BIND_HOST` follows the existing `ADMIN_PORT` precedence: process environment, raw config, safe default. Allow `127.0.0.1` or `0.0.0.0`; reject invalid values before opening a socket or creating session state. Compose fixes internal and external ports to 59009 so existing exact Host/Origin checks continue to match. `restart: unless-stopped` already manages the process lifecycle. Console readiness still requires an HTTP check; the existing image healthcheck measures bot heartbeat.

## Verification Plan
Run only admin-console and workflow HTTP integration tests, typecheck and build. Validate Compose without printing secrets. Pin the current image for rollback, build a dependency-free overlay and probe it with isolated data. Compare runtime configuration allowing only the declared admin environment and port mapping. Check production HTTP, static assets, guards, worker/heartbeat freshness and one controlled restart. Never send a test Telegram message or trigger a production workflow.

## Engineering Review
Architecture: the existing single-process lifecycle solves restart ownership. Quality: one validated setting and no new runtime abstraction. Tests: verify actual bind addresses, fail-closed invalid settings, existing sessions and request guards, plus Docker forwarding/restart. Performance: no added steady-state work. Trade-off: admin availability remains tied to bot startup; splitting services would add lifecycle and shared-session coordination outside this request.
