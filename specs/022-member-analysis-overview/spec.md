# Cross-group member analysis overview

## Goal
The owner viewing a member tree needs a consolidated comparison, assessment of available evidence, and activity trends.

## Contract
- Show a table per evidenced group with observed archive messages, bot interactions, analyzed counts, profile source/status, topics and communication observations.
- Summarize coverage, missing profiles and the most represented group within the bounded scan. Do not conflate archive counts and bot interaction counts or present them as unique combined messages.
- Derive a 28-day activity chart from exact sender messages, using complete calendar days in UTC+07:00, excluding today. Compare the two 14-day periods with exact counts; zero/low samples and partial coverage must remain explicit.
- Aggregate existing topic labels only, retaining their source groups. No identity matching beyond existing exact Telegram ID and no new personality, sensitive-trait or psychological assessments.
- Expose group/source links. Derived observations remain in their original group and opt-out/policy checks continue to apply. Deleted/protected messages do not enter the histogram.
- Read-time aggregation only; no schema, persisted index, new provider call or dependency.

## Acceptance
Date boundaries, invalid dates, exact sender isolation, deletion/protection, empty and limited data, topic-source grouping, HTML escaping, and real browser review.
