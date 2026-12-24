# Account member-name verification — 2026-12-16

Status: DONE_WITH_CONCERNS. Deployed; live HTTP and Chrome confirmation passed. The existing slow initial archive loading and process-local cache limits remain documented below.

## Root cause and bounded change

The member-name endpoint previously read Bot API getChat only. Archive-only members have sender IDs without bot interaction names or analyzed profiles. Avatars already used the connected account, so a real photo could appear next to “Chưa đồng bộ tên”.

The endpoint now passes exact account/group/user/source-message evidence to an account-first identity reader. A focused Telegram adapter validates the connected account, message ID, group and sender before extracting first/last name and username. The existing observer enforces allowed groups and rechecks connection identity. ConsoleData rechecks local scope, opt-out and source validity after the asynchronous read. No new Telegram connection is opened.

The reader deduplicates scoped requests, runs at most four upstream operations, queues at most 64 additional requests, and retains concurrency slots until upstream settles. Requests have a 45-second overall deadline and a 12-second upstream cancellation signal. Successful names are cached for ten minutes by account/group/user. A failed refresh can return an explicitly stale cached name without renewing its freshness. Bot API fallback/backoff remains independent. Deleted accounts receive a distinct label; no profile analysis is required.

## Automated evidence

- Before implementation, the new focused cases produced eight expected failures, including account-only lookup, scoped routing and source deletion during lookup.
- Five identity/avatar/registration test files passed 45 tests after implementation.
- `tests/admin-console.test.ts` passed another 22 tests: 67 focused tests total.
- `npm run typecheck` and `npm run build` passed.
- Candidate image built using `--network none --pull=false` over the pinned Spec030 image.
- Read-only, network-disabled candidate probes passed entrypoint syntax and module imports; twelve mocked account-only names resolved with a measured concurrency peak of four.
- The full test suite was not run. Focused coverage includes exact identity validation, cancellation, queueing/deduplication, scope isolation, Bot API rate limiting, stale fallback, deleted accounts and archive-only members without a bot database.

## Live evidence

Before deployment, Chrome showed 11 archived members of “Êu Êu 2028 - Rực lửa”, all with zero bot interactions and no analyzed profile. Seven names were unresolved, matching the supplied screenshot. The fixture was restricted to this group's exact archived sender/message pairs.

`live-check.json` records authenticated HTTP checks at 07:53:02 UTC. All 11 members returned a non-placeholder name from Telegram, including all seven previously missing names. The eleven concurrent checks completed in roughly 4.4–6.0 seconds each. One additional check of the previously verified deleted account returned “Tài khoản đã xóa” with `deleted: true`. Names are the account-visible Telegram names and may include contact aliases. No Telegram messages or profile-analysis jobs were triggered by these checks.

## Chrome confirmation

After reloading the deployed admin and reopening Hồ sơ thành viên for the same group, a read-only DOM check returned eleven named rows with no “Chưa đồng bộ tên”. All eleven still displayed “Chưa có hồ sơ”, confirming name resolution is independent of AI profile analysis. The seven formerly unresolved rows displayed A Quang Epay, A Công ETC, Portgas.D.Ace, Football Live Goals, Em Minh EPAY, E. Dũng EPAY and EPAY.Trung Pham. Existing username suffixes appeared where Telegram supplied them; local initials updated from ID digits to the resolved names. A screenshot confirmed the visible rows and the unchanged no-profile labels. The admin tab was left open on the result.

Scoped whitespace and conflict-marker checks passed. The first no-index whitespace wrapper treated Git's ordinary difference exit code 1 as a failure; accepting that documented difference code while rejecting whitespace/error codes completed the check without changing source files.

## Release evidence

`deployment-check.json` records health, exact image, matching configuration and all 53 expected artifact hashes. The release changes six compiled modules plus their source maps and one browser renderer (13 files).

- Release: `cuc-suc-agent-os:spec031-2026-12-16t07-49-14-448z`
- Image: `sha256:9680cc1a970504ba4a97849eb6bbccbccfa64dde90b0000984958e30cc51d2be`
- Rollback: `cuc-suc-agent-os:rollback-spec031-2026-12-16t07-49-14-448z`
- Healthy; zero automatic restarts; fresh worker and bot heartbeats; connected MTProto; no checked startup failure codes.
- Loopback publication remains `127.0.0.1:59009:59009`; environment, mounts, restart policy and account authorization match the prior release.

The five pre-existing compiled modules targeted by this release matched the running image before edits. This allowed the scoped overlay to exclude unrelated dirty workspace changes, including the previously excluded archive daily-count work. The old container stopped before its replacement started; this rollout did not need writer-lock recovery. No dependencies, persistence schema, auth rules, group permissions or existing mute state were changed. No commit/push was made.

## Remaining limits

The cache is process-local and resets on restart. Standalone admin without an account adapter still relies on Bot API and stored names. Deleted/inaccessible historical messages can prevent a fresh lookup. Cross-group caching is intentionally separated. Live verification covers all members of the reported group and one deleted-account regression, not an exhaustive sweep of all groups. Initial overview/member archive reads remain slow on the current Windows bind mount.
