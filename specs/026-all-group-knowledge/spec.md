# All-group knowledge overview

The owner requested an All groups option in Knowledge. Add it to the existing scope selector while retaining single-group access. The all-group view reads the existing owner-authorized, scoped knowledge/extraction APIs, shows a bounded combined graph, preserves each node's account/group provenance and permits drilling into that group's Knowledge view.

Identical IDs, labels or topics across groups must remain separate; combining the display must not invent semantic relationships. Sample up to 200 nodes fairly across sources and keep only edges with visible endpoints, capped at 500. Expose source totals, partial failures and sampling limits. A source coverage table distinguishes empty groups from failed reads. Do not run collector, indexing or analysis actions implicitly. Single-group action buttons and RAG links are replaced by clear scope guidance in the combined view.

Keep 3D/motion defaults and store the all-group layout separately from individual group layouts in the browser.
