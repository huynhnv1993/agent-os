# Separate text delivery with verified mentions

Status: implemented and deployed; see verification.md. Uses the existing constitution and action pipeline.

## Requirements and clarification

The application must support user-requested separate text messages in the current group, with actual Telegram mentions. No greeting-specific router, hardcoded recipient, username or group. The model chooses recipients and wording; the application validates and delivers. A known-member list is not an exhaustive Telegram membership list.

Expose discoverable `get_group_members` and `send_messages` tools. Mention references use IDs returned by this group's roster. Validate referenced membership before sending; deny unknown, departed or uncheckable recipients. Preserve sender intent authorization and bot publication permission. Do not send to arbitrary chats or DMs. Bound delivery to ten attempts per turn, serialize sends, stop on transport failure and do not blindly retry ambiguous sends. Report exact delivery results and avoid repeating delivered messages in the final reply. Record sent messages in conversation context.

## Plan and acceptance

1. Reproduce missing schema capability with a focused regression.
2. Add typed batched text delivery and known-member discovery through the existing catalog/executor/publisher.
3. Keep authorization, scope, deduplication, membership and partial-failure boundaries executable.
4. Verify mention entities (including Unicode and members without usernames), failures, denied intent, repeated rounds, per-turn limits and real pipeline history.
5. Probe configured model with synthetic roster and no Telegram execution; build/recreate authorized service and check runtime hashes/health. Keep the recently unlocked group unlocked.

Trade-offs: no full member-list API or new persistent schema; stale roster entries are checked at delivery. Bounded sends can leave a large request partial. No automatic flood retries or unrequested Telegram test messages.
