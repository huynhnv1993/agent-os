# Feature Specification: Knowledge network and RAG laboratory

**Feature Directory**: `specs/023-knowledge-network`
**Status**: Implemented and locally verified

## User Scenarios & Testing
- P1: The owner can distinguish exploring stored knowledge from testing retrieval. RAG shows a question, ranked results, actual execution trace and packaged context; it does not repeat the extraction catalog.
- P1: The owner explores a real group-scoped network, selects a node, reads its content and relations, and follows evidence to validated message quotations.
- P2: Search, relation filters, zoom, pan and a keyboard-accessible node selector make the bounded network usable.

## Requirements
- FR-001: Compose existing authenticated knowledge and extraction reads. Namespace asset, extraction, source revision, domain and topic IDs. No cross-group joins.
- FR-002: Distinguish stored directed relations, cited evidence and structural category links. Matching category labels is not semantic inference. Do not invent asset/extraction joins.
- FR-003: Show actual visible counts, backend totals/limits, and nodes with no stored relations. Bound rendering to 200 nodes and 500 edges. Include readable empty/error states.
- FR-004: A node inspector exposes content, provenance, stored relation rationale and source revision/quote where available. Escape all dynamic content.
- FR-005: RAG shows numeric ranking scores, never confidence percentages. Vector search, generation, publication and learning must reflect returned trace states, including skipped stages.
- FR-006: Drag an individual node to separate overlapping clusters; connected endpoints follow without altering graph relations or other node positions. Coordinates respect zoom and pan. Arrow keys move focused nodes; Shift increases the step. Filters preserve positions during the current view; a separate layout-reset button restores the initial layout. Pointer cancellation/release stops movement.
- NFR-001: Read-only UI; no new provider call, package, database/schema/config/auth change, RAG write or model training. Preserve source validation and opt-out controls in existing APIs.
- NFR-002: Local admin remains on port 59009. Lifecycle cleanup on navigation; responsive layout; keyboard selection; reduced motion; no continuous simulation.

## Clarification
“Mạng nơ ron AI” is implemented here as an interactive knowledge network. It is not a view of model weights or evidence of neural training. A semantic similarity graph or model training requires a separate design and evaluation.

## Success Criteria
- SC-001: Focused tests cover edge provenance, ID/revision isolation, caps, filtering, deterministic finite layout, escaping and honest RAG status rendering.
- SC-002: Typecheck/build and relevant existing admin tests pass.
- SC-003: Real browser review verifies graph selection/search/filter/zoom, RAG query and layout with current stored data; record limits honestly.
