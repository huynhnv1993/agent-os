# Account-backed member names

Status: implemented, deployed and verified on 2026-12-16. All 11 members of the reported group now show names, including seven previously unresolved members. See verification.md.

## Context and goal

Archived groups without the bot show avatars but unknown member names. Identity lookup currently uses Bot API getChat only; archives retain sender IDs and can exist without bot interactions or analyzed profiles. Resolve names through the existing account observer, independently of profile analysis.

## Clarification and acceptance

- A member with only archived messages and no bot profile can show their Telegram name and username.
- Validate exact account, group, source message and sender; retain current group restrictions, protected-source checks and opt-outs before and after remote reads.
- Prioritize the account source; keep Bot API and stored names as fallbacks. Bot rate limiting must not suppress account lookups.
- Limit concurrent reads, bound the queue, use cancellation/deadlines, deduplicate and scope caches by account/group/user. Do not cache transient failures as permanent missing names. Retain an expired successful name as explicitly stale fallback during a transient failure.
- A Telegram-deleted user is labeled Tài khoản đã xóa. No AI inference, face identification, Telegram messages, new login, dependency or schema changes.
- Verify IDs from the supplied screenshot in its actual group, with live HTTP and Chrome after deployment. Do not infer identity from avatar content.

## Limits

The in-memory cache resets with the process; persistent identity storage is outside this change. Telegram may withhold an entity or a historical source may disappear. Missing names are not evidence that a member needs AI profile analysis.
