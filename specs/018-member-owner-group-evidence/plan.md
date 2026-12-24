# Plan

1. Reproduce missing archive branches using current data and a failing regression.
2. Extend the admin's existing read model with explicit archive-owner evidence; reuse it for member listing, tree and avatar scope.
3. Explain evidence in the existing UI, keeping account-qualified branch navigation.
4. Run focused tests/build, restart only the local admin, review the original scenario in a browser and record verification.

Trade-off: historical archive evidence is useful immediately without adding persistence. Current membership still requires a successful, timestamped Telegram group-list observation; this change makes no live-membership claim.
