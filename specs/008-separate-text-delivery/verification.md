# Verification — separate text delivery

Date: 2026-12-14 (Asia/Bangkok).

## Implemented scope

The existing tool catalog exposes get_group_members and send_messages. Recipient selection and wording are model-driven. The executor validates the current group, exact authorized action, known member IDs and live membership. Publisher checks group policy and bot permissions, preserves topic and produces Telegram text_mention entities plus message receipts. No greeting-specific routing, fixed people or group names were added.

Delivery is serial, bounded to ten attempts per turn and stops on failed/uncertain transport. Review found that an alternative wording could bypass exact-item deduplication in a later ReAct round after a timeout. A shared stopped state now closes delivery for the rest of that turn; the regression covers the differently worded retry. Successful sends are recorded in conversation context. Completed batches suppress the redundant final response.

## Verification evidence

- 63 tests passed across message-delivery, e2e-ai-pipeline, action-authorization, publisher, agent-v2, disabled-groups and openai-chat-provider.
- Build passed after the delivery-stop correction.
- Configured-model semantic probe: 3/3 passed; separate individual greetings and non-greeting notices discovered tools, read the synthetic roster and passed real semantic authorization. An ordinary greeting did not create a batch. See semantic-probe.json and its runnable script.
- No Telegram test messages were sent. The E2E pipeline tests use mocked Telegram transport; model probes only plan and validate authorization.
- Typecheck passed. Docker image rebuilt and container recreated successfully.
- Runtime verification passed at 15:14:42 UTC+7: healthy, zero restarts, fresh heartbeat and MTProto connected; all nine checked compiled modules match local build; zero matching critical startup log events. See deployment-check.json.
- Group policy is unchanged: zero disabled groups. The previously unlocked group remains unlocked.
- Initial Docker health was already healthy while the heartbeat still belonged to the previous process. The stricter freshness gate correctly failed; verification passed only after a heartbeat from the new process was available. This is a limitation of the existing Docker health check, not proof of a new-process failure.

## Limits

The roster lists observed members, not every Telegram member. The turn cap can leave larger requests incomplete. Successful delivery requires a receipt; a timeout may mean the network accepted a message but the response was lost. Such attempts are not retried automatically. Deduplication and the stopped state are per-turn and RAM-only, not persistent exactly-once delivery. Three planning probes do not establish general model reliability. Existing image-provider edit failures are outside this change.

## Review scope

Focused source review of the new delivery path, authorization integration, publisher and pipeline, using the gStack review checklist. This is not a repository-wide PR/base-branch review; unrelated pre-existing edits remain. No database schema, package installation, model/provider credential or group-policy change is included. Broader RAG work is proposed separately in docs/architecture/2026-12-14-tools-rag-roadmap.md.
