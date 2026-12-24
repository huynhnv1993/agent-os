# Member avatar verification — 2026-12-16

Status: DONE_WITH_CONCERNS. The avatar change is deployed and verified. Initial admin/archive loading remains slow; the verified photo count is limited to this group and configured account.

## Root cause and result

The archived AI khắp mọi nơi group contains 13 exact user IDs. A read-only Telegram diagnostic checked source-message ownership, sender metadata, refreshed users and full-user photo fields. Seven users expose real photos, five active users expose no photo, and one archived user is deleted. No additional personal/profile/fallback photo appeared. Telegram Web renders the five active users as initials with zero image elements in those avatars. The old admin question mark made this look like a missing-download defect.

The shared renderer now shows local initials immediately, with a stable color derived from user ID. A successfully loaded photo hides the initials; a failed photo keeps them visible. Existing name hydration updates initials and accessible labels. Names missing from the archive use the final two ID digits. The renderer is shared by member profiles, tree roots and message senders. This is not a claim that all 13 users have downloadable Telegram photos.

## Focused verification

- `npm run test -- tests/admin-member-avatar.test.ts tests/admin-member-registration.test.ts tests/admin-message-senders.test.ts --no-file-parallelism`: 23/23 passed before release.
- `npm run typecheck` and `npm run build`: passed before release.
- Browser module syntax checks and network-disabled candidate-image import/render probes: passed.
- Runtime verifiers passed syntax checks and executed successfully after rollout.
- Full suite was not run; the release changes three static UI files.

## Live HTTP evidence

`live-check.json` records all 13 scoped avatar requests at 07:20:54 UTC. All seven known available photos returned HTTP 200, JPEG, and 6,166–10,855 bytes. The remaining six returned three HTTP 404 and three HTTP 503 responses. HTTP 503 is temporary unavailability and is not evidence of photo absence; the independent metadata diagnostic establishes which accounts expose no photo. The UI correctly handles both unavailable and temporary responses.

## Chrome verification

The deployed page at http://127.0.0.1:59009/ was reloaded and the AI khắp mọi nơi account group selected under Hồ sơ thành viên. After the archive read completed, all 13 profiles rendered. Scrolling activated lazy image loading for the final rows. A read-only DOM check confirmed exactly seven complete images with natural width 160, each with its fallback hidden, and six visible local fallbacks with no loaded photo. The fallback texts were CP, DN, H, P, P and 99. Screenshots confirmed the visible presentation at the top and bottom of the member list.

Sang Le's row displayed a loaded photo and the existing registration status “Đã đăng ký khuôn mặt · 1 mẫu · 15:07 10/12/26”. This check read existing labels and image-load state; it did not identify a face or perform registration. Telegram contact aliases may produce different initials from admin display names. The 13 archived profiles also differ from Telegram Web's 11 current members.

## Deployment evidence

`deployment-check.json` records a healthy `cuc-suc-bot`, zero automatic restarts, a connected MTProto session, fresh bot/worker heartbeats, matching runtime configuration, and all 49 expected artifact hashes. The release overlays only `src/admin/web/app.js`, `src/admin/web/inspectors.js` and `src/admin/web/style.css` on the pinned prior image.

- Release: `cuc-suc-agent-os:spec030-2026-12-16t07-14-59-014z`
- Image: `sha256:8c8f39492a45e1371f9cd4253859ae7705f712583372c2e43ad798e8ad60c267`
- Rollback: `cuc-suc-agent-os:rollback-spec030-2026-12-16t07-14-59-014z`
- Published port: `127.0.0.1:59009:59009`; restart policy remains `unless-stopped`.

The previous container was stopped before replacement. A remaining writer lock was moved to the release backup only after confirming its owner was the stopped container and excluding other workspace writers. Environment, mounts, account authorization and data were preserved. No dependency, schema, auth or privacy change was made. No Telegram messages were sent and the existing mute state was unchanged. No commit or push was made.

## Residual limits

This verification covers all 13 archived profiles of the named group, not a bulk audit/download of every member in all groups. The shared presentation applies throughout admin. Telegram can return photos only within the configured account's access; local initials provide a complete display where no image is available. This release does not add a persistent avatar export or an automatic bulk-download job. Initial overview/member reads took several minutes during browser QA; that existing performance issue is outside this UI-only release.
