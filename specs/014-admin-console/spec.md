# 014 — Local owner data console

Date: 2026-12-15. Scope: first usable read-only admin console following the owner's feature requests and explicit UI skills/browser-review instruction. Prior design: [proposal](../../docs/architecture/2026-12-15-admin-console-proposal.md).

## Goals and acceptance
- P0: see account/group collection, actual message/media content, archive coverage and failures, existing RAG statistics and source retrieval, cognitive assets and non-secret configuration.
- Separate archive availability, local analysis, RAG indexing and permission to use knowledge. Do not infer complete coverage from a completed history scan.
- Owner access through a local one-time launch link and HttpOnly session cookie; listen only on loopback, reject foreign Host/Origin, no mutation APIs or arbitrary paths, no filesystem/SQL access from browser.
- Respect disabled groups even for content routes; show exclusion status separately without reading their chat contents.
- Read SQLite with readOnly/query_only, avoid normal constructors/migrations and retrieval outcome recording. No provider calls or Telegram sends.
- Vietnamese, light editorial workspace, strong typography, scoped tables/timeline, accessible navigation, loading/empty/error states and responsive widths. Use ui-ux-pro-max and frontend-design; review in a real browser.

## Clarifications
MVP configuration is view-only. Collection overrides, OCR/STT, semantic generation, exports, data mutation and learning admission remain follow-up work from the proposal. Existing account archive is deployed separately under Spec 013 approval. The console is a separate host process using existing Node/TypeScript; no new packages or public network exposure.
