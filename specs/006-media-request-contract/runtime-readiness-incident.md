# Runtime face-model readiness incident — 2026-12-14

## Evidence

The first real retry after Spec 006 deployment failed at 13:11 UTC+7. The trace selected the face output and the intended indexed source. Tool work consumed 62.7 seconds; `publish_media` reported `The operation was aborted due to timeout`. This was not a Telegram delivery failure.

The container cache contained the detector but lacked the 260,665,334-byte recognition model. `ensureSessions()` downloaded missing assets inside `extractFaces()` with a 60-second fetch timeout. The Windows model cache already held the complete file. The file was copied into the existing persistent Docker cache; host and container SHA-256 both equal `4ab1d6435d639628a6f3e5008dd4f929edf4c4124b1a7169e1048f9fef534cdf`.

## Recovery and prevention

- Preserve model choice and recognition thresholds. No person-specific rule, alias override, sender fallback or consent bypass.
- Prepare missing model files once in the background at startup, outside conversational inference. Stream into unique temporary files, reject undersized results, then atomically promote them into the persistent cache.
- Inference checks cache readiness and returns a specific missing-model error immediately. It never initiates a download in the chat path.
- Publication observations identify the current processing stage and elapsed time, so an inference failure is not attributed to Telegram delivery.
- Add focused tests for missing assets without network access, coalesced background preparation, truncated downloads and inference-stage failure reporting.

## Actual-engine probes

The replay script derives the failed request from audit data, opens group/face databases read-only, and runs the deployed engine against the existing source. Telegram delivery and approval-card APIs are replaced by local captures. No biometric vectors are logged, and no group messages are sent.

- Default session settings: 72.9 seconds total, 72.5 seconds face extraction, 10 faces detected. The handler reached `pending_consent` with one matching target. Existing group consent policy remains effective.
- Diagnostic one-thread variant: 80.8 seconds total, 80.4 seconds extraction, same outcome. It was slower and was **not adopted**. Production inference thread settings remain unchanged.

The earlier 6/6 model probes measured tool planning, not availability or performance of local ONNX model assets. Startup health alone was insufficient. Final deployment verification now includes cache readiness and this runtime path.

## Focused verification

- 40/40 tests passed across `face-model-readiness`, `media-request-contract`, `e2e-ai-pipeline` and `disabled-groups` on the final source.
- The biometric/crop-focused run also passed 33/33 tests before the unique temporary filename cleanup refinement.
- Typecheck and build passed. No recognition threshold, model, inference thread configuration, database schema or consent policy was changed.
- The new download preparation is shared within the service and streams to a uniquely named temporary file; concurrent callers reuse the same preparation promise. Truncated responses are rejected and partial temporary files are removed.

## Deployed recovery and final actual-engine result

- Rebuilt/recreated image: `sha256:d3eede80595a2d4b84e0228fb0944d1d76bb859d89afd9ac610fc20649dfdc9d`, started **13:22:53 UTC+7**.
- Deployment check: healthy, zero restarts, MTProto connected, no critical startup log lines, **11/11 deployed modules** match the local build. Both model assets are ready in the persistent cache.
- Disabled-group policy unchanged, **25/25 files unchanged**, no additions or removals. Evidence: `readiness-baseline.json` and `readiness-check.json`.
- Final replay completed **13:24:46 UTC+7**: **72.87 seconds total**, 70.79 seconds extraction, 10 detected faces. The normal consent gate was reached, then approval was simulated strictly within the diagnostic process. The real crop code produced one **15,958-byte JPEG**, captured by the fake publisher. See `runtime-face-probe.json`.
- **Zero external posts.** The replay's `fulfilled` describes successful creation and capture under simulated approval; it is not evidence of Telegram delivery or a real consent approval. Actual group sending still requires the existing consent interaction.
- Residual limitation: cold CPU processing of this ten-person image takes about 73 seconds. No claim of instant response or full Telegram end-to-end acceptance is made.
