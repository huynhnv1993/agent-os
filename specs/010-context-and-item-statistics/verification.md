# Verification and review

## Evidence

- TypeScript typecheck and build passed.
- 102 tests passed across 11 scoped files: semantic assessment, calendar item statistics, pipeline integration, causal engine, cognitive graph, analytics, OpenAI adapter, explicit action authorization, search availability, image focus and message delivery.
- Eight configured-model synthetic probes passed. The model correctly distinguished criticism plus a new task, sarcastic praise, abandonment with laughter and genuine praise. It excluded irrelevant image/poll lessons, retained relevant image/statistics lessons, generated analyze_domain with requested items/cutoff, and produced a short apology without irrelevant warnings. See semantic-probe.json. Assessment calls took approximately 1.8–2.3 seconds in this run; general accuracy and future latency are not guaranteed.
- Read-only computation against the existing 42 validated XSMB observations found complete coverage for 2026-11-14 through 2026-12-13. Item 83: 9 occurrences across 8 days, last observed 2026-12-03, exact gap 10 days. Item 81: 5 occurrences across 5 days, last observed 2026-12-12, exact gap 1 day. Sources recorded in storage include xoso.com.vn and xskt.com.vn. These are stored-source results, not fresh independent external corroboration. See stored-statistics-probe.json.
- No Telegram test messages, credential changes, schema migration, package additions, commits or group-policy changes.

## Review findings and disposition

- Candidate retrieval no longer implies applicability. Only validated selected asset IDs are rendered/attributed; unselected image lessons cannot load old images merely by unlocking tool groups.
- Conversation feedback records diagnosis and regression evidence but does not create mandatory tool preconditions, add domain keywords, enrich assets or compile correction playbooks. Explicit diagnostic/maintenance paths retain their existing behavior.
- Live response preflight retains independent output checks while disabling learned token-overlap tool/warning enforcement. The authorization and publisher gates are unchanged.
- Semantic assessment uses no tool capability and cannot select unknown IDs. Invalid output drops optional guidance and does not block a normal reply or grant praise credit.
- Calendar computation excludes future/unvalidated/malformed observations, deduplicates matching same-day records, rejects conflicts, distinguishes duplicate hits from hit days and labels uncertainty when dates are missing. Historical input is bounded by the existing 365-row storage API.
- Existing automatic collector is reused. Additional search providers, fresh multi-source comparison and correlated consultation with other bots remain separate work; this patch does not claim to implement them.

## Deployment

Docker rebuild and recreate are authorized by the ongoing task. deployment-baseline.json records the previous image and unlocked-group policy. deployment-check.json is the authoritative measured result after recreation: compiled hashes, fresh heartbeat, observer connection, health, restart count and startup-error scan. Bounded monitoring is not continuous monitoring or evidence of a real user interaction after deployment.

Measured at 2026-12-14 16:03:54 UTC+7: healthy, zero restarts, heartbeat age 17.8 seconds, MTProto connected, all 18 compiled module hashes matched, no matching critical startup events, disabled-group count zero and policy unchanged. Image: sha256:5298b269108c657b541a4bb7016b4b4b3f3811c41bdc654849aadef3882571e4. Initial verification captured the health state while starting; the checker now refreshes container state after waiting for the fresh heartbeat. The subsequent check passed without another restart.
