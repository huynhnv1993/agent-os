# Message sender presentation

Follow-up requirement: show an avatar, name and username on every archived message. Render a stable exact Telegram sender ID immediately and hydrate the current name with the existing bounded metadata reader. Use the existing avatar precedence and fallback.

Older message pages must work even if their sender is absent from the newest 5000-message member scan. The authenticated name/avatar reads accept an optional source-message ID and validate the exact group, sender, message ID, deletion/protection state and opt-out before fetching metadata. This does not create new access to unrelated people or change session authentication. Group/channel sender IDs and missing IDs remain explicit fallbacks.

Verify exact-source success without a bot database, mismatched/deleted/protected/opted-out sources, invalid IDs and renderer fallbacks; inspect live names and loaded images in the browser.
