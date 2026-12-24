# Queue diagnosis and correction — 2026-12-15

The owner observed many pending jobs. Live receipts confirmed ongoing work, including a six-profile update, while pull requests had no new admin pass during a bulk analysis batch. The scheduler always sorted every non-pull ahead of every pull. This could starve collection whenever analysis continued arriving.

Early receipts also recorded only `finishedAt`. The new strict monitor discarded 13 such receipts and then displayed their requests as queued. They must remain terminal with an explicit unverified legacy outcome; an old scheduling receipt does not prove real processing completed.

Correction: normalize the legacy terminal timestamp only in the read model. Alternate collection and analysis passes using the last recorded attempt, rotate older requests within each lane, honor future retry times, and reuse the ordering in the monitor. The worker stays sequential, preserves the existing ledger/checkpoints, and does not retry terminal requests. The heartbeat adds an optional scheduling-policy label so the console reflects the running worker during rollout. No ledger/checkpoint format, Telegram quota, group policy or provider configuration changes.

The manual pull also awaited the complete active background collection pass while occupying the admin worker. It now defers for 15 seconds with an explicit collector-busy reason, retaining existing counters and releasing the admin worker for other jobs. The selected source is not called concurrently and the background pass remains intact. A deterministic held-background fixture verifies deferral and subsequent successful collection.

Trade-off: this is fairness between passes, not preemption. A running group analysis still completes before the next pass. No progress percentage or ETA is inferred. Tests must cover a bulk queue across restart and the actual legacy receipt shape. Runtime replacement must retain the existing environment and verify the resumed queue.

Deployment status: the host console correction is live. The `spec021` worker image is built and tested but has not replaced the running `spec020` worker. The supplied AGENTS.md requires confirmation before deployment. The prepared deployment script checks the current image/environment, backs up state after stopping writers, retains a rollback image, then recreates the single bot service. Until approval, the console continues displaying the old worker's actual analysis-first ordering.
