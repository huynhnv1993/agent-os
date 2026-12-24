# Owner archive retrieval

Approved context: deploy the prepared Spec021 worker and implement the missing archive-to-admin-RAG path identified by the December 15 audit.

The owner can index archived message text/captions and retrieve it in the existing RAG laboratory, including groups without bot databases. Indexing is account/group scoped, durable, bounded and resumable. Repeating an index operation rechecks current revisions without duplicate sources. Results include message IDs, revisions and dates. Deleted, protected, opted-out, wrong-scope and stale revisions cannot enter returned evidence. Validated extraction results participate as a separate source collection with their existing coverage limits.

The index is owner-only derived data under maintenance, using atomic JSON files. No SQLite schema migration, bot-memory admission, publishing, model calls or package installation is needed. This slice performs lexical retrieval; it must not label stored text as embeddings or claim vector inference. Media captions are eligible; binary media understanding is out of scope.

Acceptance: isolated account/group fixtures, restart/replay, edits/deletes/opt-out/protection and mutation during a pass, bounded multi-pass completion, honest empty/current outcomes, UI source counts, real runtime indexing/query and browser review on the fixed port 59009.
