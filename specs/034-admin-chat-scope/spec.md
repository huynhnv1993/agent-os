# Admin chat scope correction

## Reproduction and acceptance

Open chat on A, submit, change to B before completion, open A from group data and return to chat. The previous implementation correctly ignored the late A answer in B but incorrectly restored B over the explicit A selection when returning. The account number alone is not a group identifier.

## Design and constraints

Use the admin selection as the source of truth for each concrete group. All-groups is explicit. An unavailable scope must require selection. Show actual group IDs, flag directly archived forwarded messages, and reject mismatched evidence before inference or display. No storage, permission, provider or Telegram publishing changes.

## Verification

Use two different groups sharing an account and message IDs, check the request scopes, inspect preview and final output during a switch, test leaving and reopening the page, and simulate mismatched evidence. Use only synthetic messages in tests.
