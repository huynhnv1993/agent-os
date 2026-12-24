# Tasks: Admin group directory

## Phase 1: Setup
- [x] Collect timing and isolate the UI and filesystem dependencies.
## Phase 2: Foundational
- [ ] Add directory contract tests and authenticated read path.
- [ ] Verify overview totals with bounded media reads.
## Phase 3: User Stories
- [ ] Show usable group navigation while computing statistics.
- [ ] Keep scope and input stable across delays, partial data, retries and navigation.
- [ ] Bound bulk progress reads and stop when closed. Verify that changed targets cannot start an unintended bulk operation.
- [ ] Verify delayed counters cannot re-enable a failed refresh. Preserve active and historical steps while polling. Check the recovery action on a narrow screen.
## Final Phase: Verification & Polish
- [ ] Verify missing groups, expired sessions, late reads, per-group retries and navigation in Chrome.
- [ ] Reject stale selections before cold media reads, including changes during an in-flight overview.
- [ ] Verify UI, workflow and member-photo regressions and record release evidence.
