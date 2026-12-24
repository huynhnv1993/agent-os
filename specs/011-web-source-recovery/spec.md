# Recover research from missing source pages

## Evidence and goal

All three user-reported documentation URLs were fetched read-only and returned HTTP 404. Search challenge responses and missing source pages are distinct failures. The current fetch_url handler lets HTTP exceptions become raw group-facing error lines; readable HTML strips navigation links, so the agent cannot discover replacement documentation through a reachable index.

## Design

Preserve HTTP status as typed transport evidence. Expose bounded same-origin links extracted from actual HTML. When a requested page returns 404 or 410, inspect at most two ancestor indexes using the existing SSRF-safe fetcher. Return the original request as failed with observed candidate links and discovery provenance; never claim the original page was read. The model chooses and fetches relevant discovered pages, with normal tool authorization/deduplication and turn budgets. No domain-specific URL mappings, guessed replacement slugs, new provider, dependencies or credentials. Do not attempt recovery after challenges, HTTP 403/429 or security failures.

## Verification

Cover link extraction/ranking, same-origin filtering, relative links, deduplication, typed HTTP errors, bounded ancestor fallback, no recovery for access limits, handler failure/success receipts and no ingestion of missing pages. Check the three reported URLs and their actually discovered replacements read-only, without Telegram posts. Run scoped tests and build, then reuse authorized deployment and bounded health verification. Search remains dependent on the existing provider; this is source navigation recovery, not a new search provider or proof of exhaustive research.
