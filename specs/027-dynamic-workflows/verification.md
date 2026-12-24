# Dynamic workflows verification — 2026-12-16

## Result

Implementation, local owner-console review and separately approved production worker deployment are complete. Real Telegram/model acceptance has not been performed, and no group workflow was activated. Existing unrelated workspace edits and the 10% 3D zoom change were preserved. No packages, DB schemas, schedules, git history or production configuration were changed.

## Automated verification

150 unique tests passed across nine scoped files:

| Command / scope | Result |
| --- | --- |
| `node node_modules/vitest/vitest.mjs run tests/dynamic-workflows.test.ts tests/dynamic-workflows-integration.test.ts tests/admin-observability.test.ts tests/admin-action-worker.test.ts --no-file-parallelism` | 37/37 |
| `node node_modules/vitest/vitest.mjs run tests/admin-console.test.ts tests/admin-archive-rag.test.ts --no-file-parallelism` | 25/25 |
| `node node_modules/vitest/vitest.mjs run tests/e2e-ai-pipeline.test.ts tests/permission-boundaries.test.ts tests/admin-knowledge-space-state.test.ts --no-file-parallelism` | 88/88 |
| Integration file rerun after prioritizing interrupted execution over cancellation | 8/8, already counted above |
| `npm run typecheck` | Passed |
| `npm run build` after final backend change | Passed |
| `node --check src/admin/web/app.js` and `node --check src/admin/web/workflows.js` | Passed |

An earlier parallel regression run had two timeouts (5 seconds for a console/member fixture and 20 seconds for archive checkpoint fixtures), plus cleanup racing the timed-out archive test. Both complete files passed sequentially without changing their assertions or timeout limits. The full repository suite was not run.

Behavior covered: invalid graphs, no writes/model during simulation, configured retrieval and branch selection, exact-content test receipts, failed-test publication rejection, independent scopes, immutable version pinning, rollback, concurrent draft conflict, concurrent enqueue exclusion, deferred collection, cancellation, restart uncertainty, session/origin/payload guards, obsolete worker capabilities, model action-envelope rejection, empty output, egress redaction and separate Telegram delivery receipt.

## Browser verification

Chrome, real owner-console source assets and HTTP endpoints, isolated temporary workspace created by `browser-fixture.ts`. Only the model and effect adapters were synthetic; retrieval read seeded local fixture evidence. The ephemeral test listener did not replace the real workspace console or modify real workflow definitions.

- Added, removed and moved a data step; edited the workflow name; saved a draft.
- Corrected a discovered display bug: a newly connected step now appears immediately after its selected predecessor. Connection selectors use human-readable step numbers.
- Simulated, published v1, ran the data workflow through the fixture worker and observed completed history.
- Edited answer source selection, maximum results and context length; simulation found one seeded source and took the answer branch.
- Queued model preview and observed the explicitly synthetic answer and trace in history. No real provider or Telegram call.
- Published v2 and selected v1 again; active version changed to v1 while draft stayed separate.
- Saved from two tabs; the stale tab received a revision conflict and retained its edited name.
- Checked desktop and 390 x 844 responsive layouts. The active test viewport measured 390 px with document scroll width 375 px; no horizontal overflow in editor/history.
- Successful fixture tab had no JavaScript console errors. The conflict response was an intentional rejected write.

Before rollout, the real owner console was restarted from the verified local build at `http://127.0.0.1:59009/`; the bot worker was not yet restarted. Live DOM verification showed the new editor with four default data steps, no console errors, and publication disabled with the explicit old-worker readiness message. No real workflow was saved, published or run during this check. Post-rollout readiness is recorded below.

## Convergence and operating limits

- No new runtime dependencies or database migration. The UI, simulation and runtime share typed definitions. Effects stay in existing adapters and scope checks remain outside the graph.
- Draft state uses exclusive complete-file revisions; published definitions are immutable and runs pin their digest. Host Windows tests and the candidate image on an isolated Windows/Docker bind mount verified concurrent writes and enqueue exclusion.
- Interrupted execution is marked uncertain/blocked even if cancellation was requested. Cancellation does not prove an unknown external effect never happened. Unknown effects and orphaned enqueue claims require manual reconciliation; no automatic replay.
- The text-answer workflow applies only to eligible short group text questions without attachment/reply/media followup. It searches evidence and writes a response; legacy tool execution and learning are outside this configurable path. Groups with no active policy retain the existing route.
- Model output passes the existing sanitizer and reply verifier. The 30-second response deadline cannot abort an underlying provider call because the current provider interface has no cancellation API. A late result is not delivered by the expired call.
- Storage caps are 400 state revisions per workflow, 30 published versions and 500 run files across the workspace. Capacity fails explicitly; there is no automatic history deletion or archive UI. At capacity, the owner can disable the custom answer policy to restore the default route, then arrange archival separately.
- Publish/run/model-preview require a fresh compatible worker heartbeat. Readiness does not prove MTProto connectivity, provider quality or production write success. Simulation validates the visited branch and mocks effects; it is not a production acceptance receipt.
- The one-time bot worker rollout is complete. Future edits to supported steps, edges and settings need no code change. New adapter capabilities still require implementation. No commit or push was performed.

## Approved production rollout

The user explicitly approved updating `cuc-suc-bot` after the local implementation report. Rollout completed on 2026-12-16, with the machine-readable receipt in [deployment-check.json](deployment-check.json).

- Base: exact running Spec024 image `sha256:5f36adb2e8609d34bdc846369e26e9ffffa32bf7bde00c9219dc5d7fd4506cf6`; its rollback tag was pinned before building. The unrelated pre-existing `latest` tag was not overwritten.
- Release tag: `cuc-suc-agent-os:spec027-2026-12-16t02-18-16-696z`.
- Release image: `sha256:eb4940eada70bd5e101dd76cfa4d92e57cadc6397c45d50c713087bbd90c3ef1`.
- Rollback tag: `cuc-suc-agent-os:rollback-spec027-2026-12-16t02-18-16-696z`.
- Packaging copied 12 feature JavaScript modules, their source maps and admin assets (39 verified files total). The unrelated local difference in `admin/archive-members.js` was excluded. Runtime dependencies matched the base; no package installation or network build step.
- [runtime-probe.mjs](runtime-probe.mjs) passed in a network-disabled candidate container with a dedicated temporary workspace bound from the actual host filesystem. Checks covered transitive imports, exclusive revision commits, concurrent enqueue, simulation without a model, publication, data-step receipts, SQLite retrieval and model preview using a synthetic generator. Zero production effects or external model calls.
- Compose recreated only service `bot`, using the immutable candidate image, existing project identity and the existing 180-second graceful-stop allowance. Environment, mounts, user, entrypoint, command and restart policy were preserved.
- The first configuration signature check flagged a Docker Desktop representation change for the Codex mount (`C:\\...` versus `/run/desktop/mnt/host/c/...`). Reconstructing the known aliases matched the original full configuration hash exactly. Verification now validates equivalent paths before using the original representation; no credential contents were read or changed.
- Post-deploy: healthy, zero automatic restarts, 39/39 artifact hashes match, fresh bot/worker heartbeats, `group-workflows-v1`, model adapter ready, MTProto connected, no recorded worker I/O error and none of the checked startup failure codes.
- Chrome on the real console showed **Worker đã hỗ trợ phiên bản quy trình này.** The answer-workflow model-preview control was enabled. **Chưa áp dụng quy trình riêng** remained visible, and console error logs were empty. No production workflow was saved, published, run or model-previewed during verification. Publication still requires a successful test of the exact draft; data execution requires an active published version.

Deployment artifacts are under `workspace/.deployment-backups/spec027-2026-12-16T02-18-16-696Z/`: `release.json`, `runtime.compose.json`, `rollback.compose.json`, staged build context and isolated probe data. They contain no captured environment values. Readiness can be rechecked without business writes using `node specs/027-dynamic-workflows/verify-deployment.mjs`.

Authorized rollback procedure, if needed: run `docker compose -p nifty-rutherford -f docker-compose.yml -f workspace/.deployment-backups/spec027-2026-12-16T02-18-16-696Z/rollback.compose.json up -d --no-deps --no-build --pull never --wait --wait-timeout 180 bot`. This restores the previous runtime image; it does not revert business data already written by later operations. No rollback was necessary for this release.
