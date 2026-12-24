# Chat scope and summary verification

On 2026-12-16 the combined Spec 033 and 034 overlay was deployed over the running Spec 032 image. The shared account is shown separately from the group ID. An explicit group selection takes precedence when returning to chat. Unavailable scopes require a new selection. Archived forwards are marked without guessing the origin.

## Evidence

- Reproduced the previous navigation bug in Chrome using two groups under one account. After the change the selected group remained active, a late answer stayed in its own conversation and the UI withheld a mismatched result.

- npm run build and npm run typecheck passed. 57 tests passed in admin-chat, admin-console and admin-archive-rag using one worker and a 25 second test timeout. These include wrong-account coverage, wrong-group citations and both forward field names. The full suite was not run.

- The 033 and 034 Chrome checks passed, including mobile layout, cancellation, stable source/coverage disclosure, grouped citations and follow-up isolation.

- The candidate ran with networking disabled and a read-only root filesystem against synthetic sources. Deduplication, revocation, no queued actions and text-only generation passed.

- Compose recreated only the bot service. MTProto was still starting at the first health check. The subsequent check verified a healthy container with zero automatic restarts, a connected observer, fresh worker and bot heartbeats, matching configuration and 65 artifact hashes. Port 59009 is loopback-only.

- Two live admin summaries completed. Each used one distinct requested group and returned exactly 32 scoped citations. No message was posted through admin chat. This verifies source scoping on these requests, not the accuracy of every generated statement.

## Release

Image sha256:6e5b9adbcbad83cf8a99aaffbc3d4af5a1daffd47b3d2183af38ddaa79c7f93c

Release cuc-suc-agent-os:spec034-2026-12-16t14-13-38-469z

Rollback cuc-suc-agent-os:rollback-spec034-2026-12-16t14-13-38-469z

See deployment-current.json for the backup directory, original Compose file, rollback override and release manifest. Run node specs/034-admin-chat-scope/verify-deployment.mjs for read-only verification of this release.

## Limits

The reported sample was stored in the selected group. Forward metadata did not establish its originating group. Summary windows remain bounded. This deployment still searches textual evidence. The member-avatar reader is a separate owner-only service.
