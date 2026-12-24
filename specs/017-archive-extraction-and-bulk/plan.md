# Plan
1. Add isolated archive extraction service using existing sandbox and provider; no packages or SQLite migrations.
2. Connect durable worker capability, extraction read API, bulk queue/status and member tree endpoint.
3. Extend current admin layout with bulk progress, extraction evidence/search and member branches.
4. Verify fixtures and runtime separately; record deployment and any remaining external acceptance gaps.

Trade-off: derived archive knowledge stays owner-only until an explicit admission workflow exists. Text extraction can run even when MTProto is disconnected; media semantic processing remains unsupported. Bulk work schedules one bounded pass per group, not unlimited inference.
