# Implementation plan

1. Add failing account-source and no-profile integration coverage to the existing identity tests.
2. Introduce a focused Telegram identity adapter using the same validated source-message approach as avatars. Inject it through the current observer and admin startup.
3. Extend the identity reader with scoped queue/cache and account-first fallback. Pass validated source evidence from ConsoleData and recheck it before returning metadata.
4. Keep UI name hydration; distinguish deleted users and retain the avatar fallback behavior.
5. Run focused tests, typecheck and build. Compare affected artifacts against the pinned running image; exclude unrelated workspace edits.
6. Release a scoped Docker layer over the current image with rollback tag, single writer checks and preserved configuration. Verify HTTP, Chrome and runtime health; document residual limits.

Trade-off: reuse the existing observer and temporary cache to avoid a new connection or persistence shape. Metadata may need to be fetched again after restart. Profile analysis remains an independent user action.
