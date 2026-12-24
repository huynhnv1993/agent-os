# Verification — member overview and message senders

Date: 2026-12-15, Asia/Bangkok. Served by the existing host admin on port 59009.

## Automated coverage

The scoped admin run passed 71 tests in eight files, including member analysis, message senders, member profiles, profile progress, extraction/tree and HTTP console behavior. Build and frontend JavaScript syntax checks passed. The subsequent queue-only changes were separately verified; see [task-center verification](../021-task-center/verification.md).

Coverage includes local calendar boundaries, excluding today's incomplete day, invalid dates, exact sender matching, deleted/protected data, opt-out, mismatched source message/group/user, a valid sender without bot DB, escaping, topic provenance and separate archive/bot counts.

## Chrome evidence

- In a real group, message cards resolved the sender name and username for the owner, another member and the bot. Visible avatars loaded; images farther down use lazy loading. Missing-image fallback remains available. No claim is made that Telegram exposes every account's metadata.
- Opened a member's cross-group tree: nine evidenced branches, eight with profiles, and one with insufficient evidence. The overview showed archive messages, bot interactions and analyzed counters separately, along with group/source labels and topic links.
- The 28-day chart compared two complete 14-day periods and provided daily numeric details. Browser inspection found the global icon rule forced an 18px SVG height; a scoped CSS correction restored the chart. Final measured SVG: 1326px wide, 180px high, 28 bars at the reviewed desktop viewport.
- Visually reviewed the summary, chart/table and message sender cards. No console errors were returned for the checked views.

## Limits

Names and avatars are current metadata or owner-confirmed stored choices, not historical snapshots. Avatar selection does not add face recognition or infer identity from an image. Member identity remains exact Telegram sender ID. The bounded archive scan does not prove current group membership or complete Telegram activity. Profile observations stay in their source groups and are not automatically admitted to bot RAG. This turn did not trigger new AI profile jobs, send Telegram messages or verify a new mobile/cross-browser matrix.
