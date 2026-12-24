# Complete missing per-group communication profiles

## Goal
An owner viewing a member tree can fill missing communication profiles for that exact member across evidenced, permitted groups. Archive-only branches are supported.

## Contract
- Show current Telegram name/username by exact user ID through the authenticated, scoped admin API; preserve an explicitly unavailable fallback when Telegram does not return metadata.
- Offer an action per missing branch and an action for all missing branches. Queue one bounded job per account/group/member, deduplicating active work.
- Use only the selected member's eligible archived messages from that group, at most 40 messages and 12,000 characters. Require at least three useful samples; otherwise persist/report insufficient data without calling AI.
- Analyze observable wording, answer-length preference, addressing, communication habits and discussed topics only. Do not infer sensitive traits, identity, health, politics, personality or psychological state.
- Require structured output and verbatim source evidence; recheck opt-out, group policy and source revisions before saving and on reads.
- Store derived profiles separately in the existing maintenance namespace; do not create bot conversations, merge personas or auto-admit content into RAG.
- Show real queued/running/completed/failed phases, analyzed message counts and evidence. Existing bot profiles take precedence; filling missing profiles is not an overwrite operation.
- Preserve the terminal job receipt when refreshing the member tree. Expose recorded read/model/validate/save steps, including skipped inference when samples are insufficient; never fabricate execution steps from a queued request.
- Preserve port 59009, configuration, source data and existing collection jobs. No dependencies or SQLite migrations.
- Worker rechecks the durable queue after each bounded pass; interactive analysis is considered before bulk pull passes, which rotate by the last recorded update. This avoids newly requested profiles waiting behind an entire 33-group sweep.

## Acceptance
Exact-user and group isolation, insufficient samples, opt-out, fabricated quotes, source changes, deduplication, provider failure and worker capability checks; focused tests and live browser review.
