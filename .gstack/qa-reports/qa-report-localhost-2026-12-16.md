# Chat kho dữ liệu • 2026-12-16

Scope: Chrome, local fixture console, two group archives, text-only test model, desktop 1366×880 and mobile 375×812.

Verified normal question, citation expansion, follow-up, scope isolation, new conversation, preview, cancellation and no horizontal page overflow. Five questions and one cancellation sent only to /api/chat. No console errors.

Regression: Open coverage while waiting. Previously, polling replaced the open disclosure and reset it. Chrome now retains the same expanded element through two polls and completion. Reference the synthetic evidence below.

Question foreground #eef2f0, background #171f1c. The previous image used a fallback light background. The browser icon also loads successfully.

No remaining findings in the scripted flow. The score covers only this flow, without a full accessibility audit or live model accuracy assessment.

![Desktop](screenshots/chat-desktop-final.png)

![Waiting](screenshots/chat-waiting-verified.png)

![Mobile](screenshots/chat-mobile-final.png)