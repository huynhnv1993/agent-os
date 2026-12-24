# Verification and review

## Reproduction

The three user-supplied Google Maps and Mapbox documentation paths all returned HTTP 404 in direct read-only requests. This is independent of DuckDuckGo's verification challenge. The previous fetch_url path propagated exceptions to generic group-facing error lines and did not expose navigation links from reachable pages.

## Implemented behavior

- Typed HTTP errors preserve status and failed URL; existing SSRF checks, redirect limits and byte caps remain in place.
- fetch_url returns structured failed observations instead of appending raw transport errors. Missing/blocked pages are not ingested as evidence. Successful fetches now explicitly report success.
- For 404/410 only, inspect at most two parent indexes and return links actually observed in their HTML, with discovery provenance. Do not claim replacement content is verified until fetched.
- Rank same-origin links by topic and path proximity. Optional query selects relevant excerpts from long HTML/plain-text documentation. No Google/Mapbox URL mappings or person/group/phrase exceptions are in production code.
- HTTP 403/429, SSRF failures and recognized HTML access challenges do not trigger recovery navigation. Navigation stops at the turn deadline. The existing per-request transport limits still apply.

## Checks

- TypeScript build passed.
- 64 tests passed across six scoped files: source recovery, search availability, agent tools, security hardening, OpenAI adapter and pipeline integration.
- Regression cases cover actual href extraction, relative links, duplicates, scripts/comments, same-origin filtering, matching source text beyond the initial excerpt, typed statuses, ancestor cap, deadlines, private redirects, no raw error lines, no ingestion on failures and HTTP-200 verification pages.
- Live source probe reproduced all three failures, discovered reachable official indexes and verified candidate pages without Telegram posts. See live-probe.json. Initial ranking over-weighted the SDK directory token; review corrected it to use the missing leaf topic plus path proximity, then reran the probe.
- Configured gpt-6-sol probe navigated only URLs observed in actual page/index results: Android examples index -> advertised llms.txt -> annotations guide -> polyline annotation example -> GeoJSON line example. It then synthesized an answer citing pages read successfully. No guessed URLs were executed. See model-probe.json. This is one bounded navigation probe, not a general reliability estimate.

## Scope limits

Search remains dependent on the current provider; this patch does not remove its verification challenge or add another search API. Static fetching cannot render every JavaScript application, but an advertised text documentation index can be read when present. Link matches are navigation candidates, not semantic proof that a page answers the task. Research completeness still requires checking relevant content, version and source coverage. No credentials, packages, schema or group policy were changed.

## Deployment

Rebuild/recreate is covered by the ongoing authorization. deployment-baseline.json and deployment-check.json record previous/current images, twenty module hashes, fresh connected heartbeat, restart count, health and unchanged unlocked-group policy. Startup verification is bounded monitoring, not an end-user Telegram test.

Deployment passed at 2026-12-14 16:33:16 UTC+7: healthy, zero restarts, fresh heartbeat aged 1.5 seconds, MTProto connected, all twenty module hashes matched, no matching critical startup errors and no disabled groups. Image: sha256:e83ff97abd3881ecd00c9643fab6ec597a2520b5612452d39e6b2770fed9a87e.
