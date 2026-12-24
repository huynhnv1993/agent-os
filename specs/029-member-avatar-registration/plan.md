# Implementation Plan: Member avatars and registration status

## Summary
Existing scoped console request -> owner-confirmed image -> queued account profile-photo adapter -> Bot API fallback. Member list/tree -> read-only aggregate metadata from the existing registration database -> status label. No new service, dependency, database or endpoint.

## Technical Context
`MemberAvatarReader` currently returns null above four concurrent reads. Bot API returns no photo for several requested users while it returns photos for others. Registration metadata exists in `.bot/faces.sqlite`, but console projections do not include it. Existing archive sender evidence includes an exact message ID usable to refresh Telegram's entity cache without guessing names.

## Constitution Check
Reuse sanctioned authenticated Telegram APIs, preserve sandbox and owner-session gates. Identity joins use exact IDs, never image similarity or names. Read metadata with an explicit read-only SQLite connection; the existing face-store initializer must not be used because it can migrate/create tables. No new enrollment or embedding access.

## Component Design
- Avatar reader: four active operations, bounded pending queue and scoped cache; queue excess must not be represented as an absent photo. The same in-flight scoped user request is deduplicated.
- Telegram adapter: resolve the requested exact user; if a source message is supplied, validate its actual sender and group. Download only the small profile photo with a byte cap and abort checks. Respect account identity and configured group policy.
- Console wiring: inject the optional account source at bot startup. Existing host/test entry points keep compatible defaults. Revalidate source evidence after asynchronous image retrieval.
- Registration projection: query only user ID, count and latest registration timestamp for the already-authorized page/root. Missing database means no registration; read failures remain unavailable.
- UI: show the registration label/count/date separately from communication analysis and avatar. Follow existing member summary/tree styling.

## Verification Plan
Scoped avatar/Telegram/console/tree tests, typecheck/build, network-disabled candidate probe with synthetic data, bounded overlay release preserving unrelated deployed artifacts, runtime configuration/hash/health checks and real browser confirmation. Keep a pinned rollback image. Check archive lock/MTProto after recreation; do not automatically discard a live writer lock.

## Trade-offs
The same bot lifecycle owns account avatars. Account-disconnected startup can temporarily fall back to Bot API. Telegram privacy/deleted/unavailable photos remain unavailable; a successful registration does not imply an available avatar. GramJS cannot abort every in-flight RPC immediately; streaming abort checks and bounded outstanding operations must prevent unbounded replacements.
