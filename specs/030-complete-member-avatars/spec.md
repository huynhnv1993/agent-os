# Complete permitted member avatars

Status: deployed and verified on 2026-12-16. All 13 archived profiles display an avatar: seven Telegram photos and six local initials fallbacks. See verification.md for evidence and limits.

The owner requests avatars for every member, beginning with the 13 archived members of AI khắp mọi nơi. Resolve missing images through documented Telegram APIs under the configured account's existing authorization. Match exact user IDs and retain account/group restrictions, source validation, opt-outs, byte/concurrency limits and owner-confirmed image priority. Do not infer identity from image contents, enroll faces, change privacy settings or acquire new login credentials.

Investigate message-sender metadata versus current/full user metadata, deleted historical source messages and transient failures before selecting the smallest fix. A bounded read-only diagnostic may reuse the configured authorization without logging secrets or persisting a new session. Production keeps the single existing observer connection.

Verification: regression tests must reproduce the observed missing-avatar condition. Typecheck/build and focused console/avatar checks must pass. Release only the affected modules over the pinned current image. Verify every member separately through authenticated HTTP and Chrome; distinguish real photos from Telegram placeholders or genuinely unavailable images.

## Findings and clarification

The exact configured account returned seven photos, five active users without photos, and one deleted user. All 13 source messages matched the expected group and sender and were not protected. Refreshing with `users.getUsers` and `users.getFullUser` did not reveal additional personal, profile or fallback photos. The hypothesis of stale/minimal sender metadata was disproved.

Telegram Web shows initials, not image elements, for the five active users without photos. Its DOM confirmed zero images inside those avatars. The admin's question-mark fallback made these ordinary initials avatars look like missing downloads.

## Design

Keep the verified Telegram photo retrieval. Replace question marks for exact member IDs with initials derived from the displayed name and a stable ID-based color. If the name is unavailable, use the final two ID digits. Show this fallback immediately while loading; hide it only after the real image loads, and restore it on failure. Update initials when the existing name lookup completes. Apply the same rendering to member lists, cross-group tree roots and message senders. Explicitly label the result as a local initials avatar, not a downloaded Telegram photo. Contact aliases may produce different initials from the admin's stored name.

No new image download endpoint, database field, privacy change, dependency or biometric operation is needed. A real-photo override remains available through the existing owner-confirmed image picker.
