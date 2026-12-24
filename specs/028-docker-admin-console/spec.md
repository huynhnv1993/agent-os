# Feature Specification: Docker-managed admin console

**Feature Directory**: `specs/028-docker-admin-console`
**Status**: Implemented and deployed; actual Windows reboot not tested

## User Scenarios & Testing
- P1: Starting the Docker bot also makes the admin page available at `http://127.0.0.1:59009/`, without a Windows Node process.
- P1: Restarting the container restores the page and authenticated reads; direct navigation renews the browser session.
- P2: A clean Docker build contains all admin web assets.

## Requirements
- FR-001: Reuse the console already started by `src/index.ts`; run one console and one bot against the existing workspace.
- FR-002: Compose publishes only `127.0.0.1:59009:59009`, enables the console, and explicitly sets its internal bind address to `0.0.0.0` and port to 59009.
- FR-003: Outside Compose the bind address defaults to `127.0.0.1`. Only the explicit IPv4 loopback and wildcard addresses are accepted.
- FR-004: The production Dockerfile copies the static admin web directory.
- NFR-001: Preserve Host, Origin, cookie, Fetch Metadata and sandbox checks. Do not publish the host port on LAN interfaces.
- NFR-002: Preserve current data, credential mounts, dependencies and workflow behavior. Keep the deployed 180-second shutdown allowance.
- NFR-003: Docker must be running. `unless-stopped` does not restart a deliberately stopped container; no Windows reboot or Docker Desktop settings change is part of this fix.

## Clarifications
The user's request to fix Docker Compose supersedes the earlier proposed Windows autostart launcher. The existing in-container console makes a second service unnecessary. The browser URL stays fixed; different host/container port numbers are not supported by the existing exact Host validation.

## Success Criteria
- SC-001: Focused admin HTTP tests, TypeScript checks and build pass.
- SC-002: Resolved Compose has exactly the loopback port mapping and the intended admin environment.
- SC-003: The deployed image serves HTML, JS and CSS through Windows loopback, denies unauthenticated API access and retains existing request guards.
- SC-004: A controlled container restart restores HTTP and bot health without a host console process. This is not an actual Windows reboot test.
