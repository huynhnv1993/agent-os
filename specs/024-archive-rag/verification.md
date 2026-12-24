# Verification — owner archive retrieval

Completed across December 15–16, 2026, Asia/Bangkok. User authorized deployment. No package install, SQLite migration, credential/group-policy change or Git mutation.

## Runtime

The approved Spec021 deployment completed with 3,688 backed-up state files. Worker heartbeat reports alternating-passes-v1; a live pull receipt increased from 500 to 600 processed messages. Existing environment and group-policy values were checked before replacement.

Spec024 adds the separate owner archive index and retrieval path. Final running image: sha256:5f36adb2e8609d34bdc846369e26e9ffffa32bf7bde00c9219dc5d7fd4506cf6. Running, healthy, zero restarts at final verification. Final replacement backed up 4,402 state files. Host admin is the sole Windows listener on 127.0.0.1:59009, PID 22328. Environment hashes, rollback identifiers and state backup locations are recorded in deployment JSON artifacts; secrets remain only in the gitignored backup directory.

An isolated image check found a missing task-monitor dependency before runtime replacement; the package was corrected. All nine included files subsequently matched their hash manifest and four admin modules imported in a network-disabled, read-only container without credentials or the live workspace. The final query fix required a second Spec024 image. Retagging had made the original manifest unavailable by its old ID; deployment stopped before stopping the live service. A rollback image was rebuilt from the same Spec021 base and exact running modules, with all nine runtime-file hashes verified, before proceeding. No container environment or mounted data was copied into that rollback image.

## Tests and browser evidence

115 distinct tests passed across nine relevant suites: archive RAG, action worker, extraction/bulk tree, observability, admin console, knowledge network, task monitor, permission boundaries and canonical sandbox. The initial fixture timeout was increased only for the 154-message disk-backed continuation test. The empty-state renderer expectation was updated for the intentional label change. Build passed after the final query correction; scoped JavaScript syntax checks passed. No full repository suite was run.

Coverage includes resumable 150-message passes, replay without duplicate sources, unchanged revisions, fresh edits, tombstones, group protection including text-only noforwards, opt-out, account isolation, source mutation during a pass, secret redaction, archive-only retrieval and validated extraction citations. A browser-discovered substring-match problem was corrected to match normalized whole words, with a Vietnamese regression fixture.

Chrome reviewed the deployed host console. The existing tab acquired a new local session after reload. A real `mạng` query in a group with zero bot embeddings returned ten cited archive/extraction results and a 3,597-character context. Normalization, archive lookup, ranking and packaging were recorded; vector, generation, publication and learning were explicitly skipped. The checked console log returned no errors. Desktop client/scroll widths were both 1,905 pixels. The tab remains open on the RAG laboratory. Other browsers and mobile layout were not re-tested in this slice.

## Background work and limits

One index request was submitted for each of 33 eligible archive groups. These requests remain durable and are not resubmitted by the read-only probe. At 00:01:39 on December 16, seven groups had 936 indexed text sources; archive totals were 18,447 messages and 1,535 saved media. MTProto was connected. Four real retrieval probes returned source-backed results, including archive-only groups. Full group/query details remain in gitignored workspace maintenance reports. Latest submitted-job status is recorded separately in indexing-status.json.

The backlog is still running; seven groups with sources does not mean seven completed histories or completed index sweeps. New messages after a scan need a later index request. Retrieval is lexical; no archive embedding, neural training, generated answer or binary media understanding was added. Validated extraction lookup retains its existing 100-item/run limits. Source texts over 32,768 characters are excluded; search caps at 20,000 indexed sources and 100 candidates and discloses partial coverage. Stored counts reflect the last indexing snapshot; returned evidence is revalidated against current originals and policy. JSON shard/checkpoint writes are replay-safe, but a failed disk operation may require retrying the recorded job. The original archive and bot databases remain independent.
