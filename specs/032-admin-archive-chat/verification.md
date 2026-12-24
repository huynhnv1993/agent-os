# Admin archive chat verification — 2026-12-16

## Scope and controls

The owner console at http://127.0.0.1:59009/#chat uses a read-only retrieval path and a text-only provider in final mode with an empty allowed-action list. There is no Telegram sender, action executor or workflow queue supplied to chat. It passes filtered excerpts and the question to the configured model. The browser polls the run and can stop accepting results. Pending provider work may finish after cancellation and retains its concurrency slot. No group messages were sent for testing.

## Verification

- npm run typecheck and npm run build passed. Five scoped suites passed 81 tests with one worker and --testTimeout=25000 after a fixture exceeded the default 5 seconds. The final two suites (admin-chat and admin-console) passed all 44 tests including pending-preview revocation.

- Chrome with synthetic data reproduced the disappearing disclosure. The regression holds the same open coverage element through two polls and completion, verifies preview, reference expansion, new conversation, follow-up, scope isolation, cancellation and no horizontal page overflow at 375 px. The prior image applied a pale fallback question background. The current style pairs #eef2f0 with #171f1c. Run node specs/032-admin-archive-chat/browser-check.mjs with PLAYWRIGHT_ROOT pointing to an existing Playwright installation and Chrome available.

- The isolated image probe passed with network disabled, synthetic archives, duplicate requests, source deletion and a text-only model. Compose retained loopback publication, mounts and configuration. Deployment matched 65 file hashes with a healthy worker and MTProto connected. See [runtime report](deployment-check.json). Rollback image was pinned before replacement.

- [Live browser](browser-live.json) returned a cited summary in 11307 ms. The question was visible. Coverage remained open across 4 subsequent polls. One POST went to /api/chat. Browser errors: 0. The preview was not yet visible at the instant coverage opened. The synthetic test holds the provider pending to verify preview separately.

- [Live API](live-check.json) used the configured provider, real eligible archives and idempotent retries. Each result contained citations. No message text, model answers, group identifiers or credentials are included in these reports.

| Turn | Time (ms) | Scopes searched | Scopes represented | Excerpts |
|---|---:|---:|---:|---:|
| One group | 9904 | 1 | 1 | 12 |
| Follow-up | 10354 | 1 | 1 | 12 |
| All groups | 83346 | 34 | 12 | 12 |

## Limits

Each run has a 180-second processing budget. A choice of all groups searches at most 100 eligible group/account scopes with up to four retrieval workers. Chat scans at most 16 nonempty index shards, 5,000 indexed messages, 8 message candidates, 4 saved extraction runs and 8 extracted items per archive. Direct scans are capped at 30 recent messages per group across groups or 150 within one group. Summaries can stop earlier. At most 12 excerpts are selected in total, so coverage and cited groups may differ. Indexed and direct scans are bounded samples. Previously extracted notes and captions are available, raw media is not interpreted. Timings are observations rather than guarantees. Checking citation identifiers and source revisions does not independently verify model interpretation.

Conversations are temporary. A restart drops pending runs. Refresh the page after a deployment and resubmit any interrupted question. A new chat clears only the selected scope.
