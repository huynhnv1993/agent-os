# Implementation Plan: Temporary Group Disable

Use one configuration denylist through the existing AdminGuard, Bot API middleware, MTProto callback, observer, scheduler, and group database enumeration. Private domain embedding catch-up also honors the configured disabled IDs. The observer keeps no new transcript; background enumerators exclude the group; scheduled jobs remain enabled on disk but do not run while disabled.

No schema migrations, new dependencies, group deletion, leaving Telegram groups, or model changes. The user explicitly authorized this exclusion followed by Docker rebuild and restart. Test in temporary storage and verify the deployed configuration and heartbeat without posting to Telegram.
