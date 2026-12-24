# Member tree: archive owner group evidence

## Context and goal
The owner tree shows four bot groups while the owner's archive has 33 groups. Telegram user ID is the correct identity key; group evidence is incomplete.

## Behavior and clarification
- Merge bot interactions/profiles and groups archived by the same exact account ID. Deduplicate by chat ID, never display name or avatar.
- Archive ownership proves prior access, not current Telegram membership. Label membership unknown; do not invent current member counts or analysis.
- Permit opening the owner's member entry, avatar and tree in archive-only groups without creating bot databases or analysis.
- Preserve origin scope, disabled/allowlist policies and per-group opt-outs. Never attribute another account's archive to this user.
- Preserve the account-qualified group key during navigation. Bound tree reads and disclose incomplete results.
- No schema, collector, authentication, model, or production bot configuration changes.

## Sender-evidence extension
The user supplied another concrete counterexample: the same sender ID appears in nine archived groups, but only one bot group. Extend the tree and member list to actual archive senders, with per-group observed counts and dates. Mention text, forwarded origin and username are not identity evidence. Exclude deleted/protected records and opt-outs. Read at most 5,000 recent messages per archive and 20,000 per tree, explicitly reporting partial coverage. Cache only bounded message-ID proof pointers in process memory and revalidate the current source before authorizing avatar access. No persistent profile or RAG write is performed.

## Acceptance
Regression fixtures cover silent groups, merged evidence, other accounts, opt-outs, policy filters, pagination and avatar access. Recheck the live owner's tree and browser navigation on the existing port 59009.
