# Design

Read action requests/results once per monitor request and join them by ID in a focused admin read-model module. Derive operational state from existing worker heartbeat and receipts without modifying their persistence shape. ConsoleData supplies permitted group labels and archive/MTProto context; the server exposes a scoped GET endpoint.

Use a dedicated plain-JavaScript task-center view with the existing dark admin styles. Keep filters mounted while replacing metric/list regions. A generation/disposal guard prevents stale async responses or polls from crossing navigation. Display ledger totals separately from the currently filtered count.

Trade-off: the existing worker emits receipts at pass boundaries, not fine-grained streaming events. The page honestly reports this limit and detects old receipts; adding streaming progress to every worker is outside this read-only slice.

Validation: pure read-model fixtures, HTTP authentication/query checks, renderer checks, typecheck/build, and browser filters/refresh/details on live logs. Restart the host admin only after confirming its PID and fixed listener; leave the active bot worker running.
