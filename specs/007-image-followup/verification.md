# Verification: image follow-up

## Cause and change

The retrieval pipeline remembered prior search parameters but did not retain the actual image it published. Deferred consent could deliver a crop after the original turn finished without updating subsequent model context. Recipient wording then caused a new subject search; the constrained-publication guard blocked the attempted edit.

`src/ai/image-focus.ts` now stores application-owned image references by chat, topic and requester. Entries expire after 30 minutes and the store is bounded to 100 contexts. Publication and edit handlers update focus only after successful delivery, including deferred callbacks. Older callbacks cannot override newer explicit selections. A missing source is reported instead of substituting an unrelated recent image. Uploads and explicit replies take precedence.

The prompt distinguishes requester/beneficiary from depicted subject, using output provenance rather than names or phrase regexes. Retrieval instructions no longer require re-searching before an edit of an established output. A constrained edit exemption requires the exact focused source and compatible subject/output/sender evidence. Fresh edit consent remains required; failed verification fails closed. Successful edited outputs become the next focus. Duplicate approval callbacks cannot execute an edit twice.

## Evidence

- Before implementation, the pipeline regression failed because the follow-up model context had no image.
- Final focused verification: **59 tests passed across 7 files** (`image-focus`, `e2e-ai-pipeline`, `media-request-contract`, `image-generator`, `biometric-face-id-v7`, `v17-docker-sync-media`, `disabled-groups`).
- `npm run typecheck`, `npm run build`, and the Docker production build passed.
- Configured chat model: **5/5 semantic probes passed**. Cases cover beneficiary wording, follow-up transformation, explicitly selecting another person, explicitly selecting self, and an explicit new image. See semantic-probe.json. No actions or Telegram sends were executed by these probes.
- Review corrected additional boundary issues: failed consent verification no longer silently edits; successful-send audit failure cannot report the delivery as failed; edit approval is single-execution; generic shared artifact state resides in the AI layer.
- Existing dirty work was preserved. No dependency, schema, credentials, production provider/model config or git-history changes.

## Provider checks and unresolved blocker

The active image provider remains `pollinations`; the existing adapter does not support image-to-image editing. A configured Windows host bridge was started hidden and authenticated health succeeded from Docker. A real synthetic edit through it returned an error reporting upstream **HTTP 503 after three automatic attempts**. Health alone therefore did not establish image readiness.

At the user's request, the existing OpenAI-compatible credential and endpoint were checked. Host and container use the same endpoint/credential. The configured proxy returned **200** for `/v1/models`, without image models in its returned data list. A real multipart synthetic-image request to `/v1/images/edits` with the configured `gpt-image-1` returned **404**, with no image. See openai-edit-probe.json. The key was not sent to a different provider. These results do not prove that a direct OpenAI account lacks image access; they describe only the configured proxy.

No provider was switched to an unverified replacement. End-to-end image editing is **not complete**: a working image-edit endpoint is still required. No additional blind retries or automatic Telegram messages were sent.

## Deployment and limits

The rebuilt container was recreated with `docker compose up -d --no-build --wait`. Deployment-check.json records the final health, heartbeat, source-hash and disabled-scope checks; deployment-events.json records the bounded 45-second observation. The initial snapshot was healthy with matching modules but MTProto startup was not yet reflected in its heartbeat; startup logs subsequently confirmed connection.

The disabled-group policy and 25 scoped files are compared to deployment-baseline.json. The previous image is recorded there for rollback. No recurring automation was created.

Implicit image focus is in memory and is cleared on process restart. For a photo sent before this deployment, explicitly replying to that photo re-establishes the source. The tests use synthetic images and stub transports; finite semantic probes do not guarantee all utterances, and no live edited portrait was delivered to Telegram during verification.
