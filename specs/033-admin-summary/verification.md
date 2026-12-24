# Summary quality checks

Build and scoped Vitest passed on 2026-12-16. 53 tests across admin-chat, admin-console and admin-archive-rag. The final build includes the revised prompt. Chrome with synthetic data verified one- and two-source expansion, collapsed controls, mobile width, progress, cancellation, follow-ups and separate conversations. Use browser-check.mjs with PLAYWRIGHT_ROOT pointing at an existing Playwright installation.

The configured text model received a synthetic sequence with a temporary suspension, a reported recovery, an API error and banter. The final sample had three cited bullets without generic disclaimers or chatter. This was a qualitative spot check, not a guarantee for every exchange.

The staged image passed the network-disabled fixture and a read-only, offline probe of the requested archive. It scanned 48 recent rows in 3677 ms, selected 32 excerpts and revalidated them in 1425 ms. No live archive content was sent to the provider for this check. No Telegram publication was invoked.

This candidate remained staged until the combined Spec 034 rollout. See [deployment verification](../034-admin-chat-scope/verification.md). The broader summary window can add latency and is a bounded sample.
