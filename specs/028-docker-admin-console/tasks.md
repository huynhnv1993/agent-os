# Tasks: Docker-managed admin console

## Phase 1: Setup
- [x] Confirm live listener, Compose, image packaging and existing startup code.
- [x] Record spec, clarification, plan and bounded verification scope.

## Phase 2: Implementation
- [x] Configure Compose, Docker packaging and validated bind address.
- [x] Add focused startup/request-boundary verification and Docker-first instructions.

## Final Phase: Verification & Polish
- [x] Pass focused tests, typecheck, build and Compose validation.
- [x] Build a bounded image with rollback and validate isolated startup.
- [x] Apply Compose, verify localhost access, bot health and restart recovery.
- [x] Preserve an orphan archive writer lock after confirming its prior container no longer exists; restore MTProto on restart.
- [x] Record results, Chrome dashboard evidence and actual reboot-test limitation.
