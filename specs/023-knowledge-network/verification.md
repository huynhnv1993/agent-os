# Verification — knowledge network and RAG laboratory

Date: 2026-12-15, Asia/Bangkok. Local host admin updated; existing Docker bot/worker and group policies unchanged.

## Changes and boundaries
The prior RAG and knowledge screens both rendered the same extraction catalog. RAG now has its own query, numeric ranked results, actual execution stages and context preview. Knowledge composes authenticated knowledge and validated extraction reads into an interactive graph. No generated links are persisted, no new inference is called, and no archive content is admitted into bot RAG by viewing the page.

Assets, extraction entries, source revisions, domain labels and topic labels have distinct IDs. Stored directed edges, cited evidence and category membership use distinct colors/patterns and inspector explanations. Dangling endpoints are omitted. Matching topic/domain text is not treated as a semantic edge. The graph is capped at 200 nodes and 500 edges, with source API counts and limits disclosed. Search includes one-hop context; relation filters do not create links. Deterministic layout stops after 100 iterations. Event listeners are aborted on navigation.

## Automated verification
- `npm run typecheck` and `npm run build`: passed.
- Browser module syntax checks: app, inspectors, knowledge network and RAG lab passed.
- Four scoped Vitest files: `admin-knowledge-network`, `admin-observability`, `admin-console`, `admin-extraction-bulk-tree`; 49 distinct tests passed after correcting one fixture expectation (an extraction and its category nodes intentionally share the same label). The three existing suites passed on the first run; all eight new tests passed on the corrected run and again after the final label-control edit.
- Covers edge kinds/provenance, source revision deduplication/isolation, no inferred joins, bounded endpoints, deterministic finite layout, filtering, escaping, skipped model/vector stages, existing read-only retrieval, source protection and admin boundary regressions.
- No full repository test suite, package installation, migration, database schema change, auth change or Git mutation.

## Real browser review
- Chrome on `http://127.0.0.1:59009/`; sole listener verified as `127.0.0.1:59009`, process 41036 after replacing the verified old host-admin process 46744.
- Sample group showed 37/37 assets, 16/19 stored relations, eight extracted entries and two cited source revisions; composition produced 59 nodes and 70 total edges. The total includes category/evidence edges, not 70 semantic relations. Three backend-counted relations were outside the returned visible link set; partial coverage is disclosed.
- Stored-relation filter plus `beacon` search showed eight nodes and eleven edges (six direct matches plus context). Evidence-only filter showed ten nodes and nine edges. Inspected stored rationale and extraction quotations, selected a source via Enter, and confirmed source revision details.
- Zoom changed to 125%; reset restored 100%. Pointer drag changed the SVG viewBox. Label toggle hid 47 non-hub labels in the large graph and exposed all labels when enabled. Final navigation/remount retained a single zoom step per click.
- A real RAG query for `định vị beacon` returned ten sources from eleven ranked candidates and a 3,839-character context preview. Normalize/source searches/ranking/context ran. Vector, generation, publication and learning were skipped and displayed as such. RAG had zero extraction-catalog sections.
- Desktop screenshots reviewed. At a 390x844 viewport override, both views had document client/scroll width 375 pixels (no horizontal document overflow), and graph selection worked. Temporary viewport override was reset. No console errors were returned by the checked browser log query. Browser tab retained on knowledge explorer.

## Limits and remaining work
This is a knowledge graph visualization, not new neural training, a model-weight visualization or proof of relation correctness. Some stored relations use heuristic/semantic rationales; displaying them does not validate them. The existing admin probe remains lexical. Vector retrieval, grounded answer generation, graph-based retrieval and learning-quality evaluation need separate implementation/acceptance. Extractions remain group-scoped and outside bot RAG. Only Chrome was exercised in this feature review; other browsers were not re-tested.

Spec Kit templates and constitution were used directly. The local prerequisite PowerShell script referenced by the skill was absent; prerequisite artifacts were checked manually. No extension hook file was present. The staged Spec021 Docker worker update remains outside this change and was not deployed.

## Individual node movement follow-up
The requested node dragging was added to the existing SVG controller and stylesheet. Native pointer capture handles movement/release/cancellation; inverse screen-matrix conversion respects the current viewport. Connected edges update directly, and the graph data remains read-only. Arrow keys move by 10 graph units; Shift increases the step to 40. Filters keep the current coordinates; “Xếp lại nút” restores the original layout. Positions reset when leaving/reloading the view.

Fresh verification: browser module syntax check and all eight knowledge-network/RAG regression tests passed. Chrome mouse dragging changed the selected source node position while all other visible node transforms and the viewBox remained unchanged; all six connected edges matched its new coordinates. Position survived a filter change. ArrowLeft then Shift+ArrowDown produced exactly -10/+40 graph units; layout reset restored the original transform. A second native drag at 125% zoom moved the node correctly, and subsequent pointer movement after release left it stationary. No browser console errors were returned. Touch dragging and pointer cancellation were implemented but not separately exercised on a physical touch device. No server rebuild/restart was necessary for these static browser module/style changes.
