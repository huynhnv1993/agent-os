# Design and implementation plan

Context: file/SQLite stores exist without an owner UI. Goals: inspect real data, troubleshoot collection and understand evidence without modifying production state.

Design: a separate Node HTTP service with a narrow authenticated read API, canonical sandboxed archive reader, read-only RAG adapters, static HTML/CSS/JS. One-time launch nonce creates an HttpOnly SameSite=Strict cookie and redirects to a clean URL; secrets remain in ignored maintenance state. No bot API route or write commands exposed.

Trade-offs: no dependency install and independent lifecycle; file queries are bounded and marked when capped. First inspector can execute existing lexical/hybrid retrieval without generating embeddings or responses, clearly labeling the actual mode. Full trace reconstruction and mutable admin operations need later specs. Loopback access is for one owner machine; remote/multi-user deployment is not enabled.

Visual direction: light warm canvas, dark green navigation/accent, serif editorial page headings and readable UI body, tabular numerals, minimal shadows, clear table hierarchy. No emoji UI icons or invented charts/metrics. Browser checks: desktop, mobile, keyboard focus, group selection/messages, source search, empty/error states and scope enforcement.

Implementation order: secure readers/API → real-data UI → focused security/data tests + typecheck/build → hidden local service → browser QA/fixes → evidence and handoff.
