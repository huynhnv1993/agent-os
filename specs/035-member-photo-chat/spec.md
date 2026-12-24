# Member photos in admin and Telegram

## User scenarios and testing
Ask for a member avatar using a Vietnamese name or @username in a selected admin group or by calling the bot in Telegram. A request for a face may show a clearly labelled avatar. A request to edit, crop or find a specific historical photo keeps its existing flow.

## Requirements
Resolve members within the current group only. Ask for a more specific identity on ambiguous names. Admin uses the owner session and existing avatar endpoint. Use the member's bot-visible profile photo first. If absent, only that member can authorize sharing their current avatar from the connected account, once, in the same group, topic and bot prompt within ten minutes. Recheck before sending. Never substitute archive attachments or face templates. Respect exclusions, mute, publication permissions and per-message deduplication.

## Success criteria
Isolated Telegram tests prove the selected photo, source topic, permission checks and no repeat. Chrome shows both example requests and recovers from unavailable images. Verify the deployed owner console without sending to real groups.
