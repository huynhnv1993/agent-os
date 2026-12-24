# Implementation Plan: Knowledge network and RAG laboratory

## Summary
Replace the fixed 24-cell knowledge grid with a bounded interactive SVG graph and remove the shared extraction list from RAG. Keep extraction details accessible through the graph inspector and a folded catalog.

## Technical Context
Vanilla browser ES modules; existing Node/TypeScript local console; SQLite reads and validated archive extraction. Reuse `/api/knowledge`, `/api/extracted`, `/api/rag`. No dependencies or migrations.

## Constitution Check
Existing group/auth/sandbox/source boundaries remain in force. Read-only frontend composition introduces no publishing, inference or learning side effect. No secrets or private source content in verification artifacts.

## Project Structure
`knowledge-network.js`: pure graph construction/filter/layout plus mount/dispose and inspector. `rag-lab.js`: focused retrieval renderer using existing real trace renderer. Integrate through app, static allowlist and scoped CSS. Tests in `admin-knowledge-network.test.ts`.

## Component Design & Contracts
Nodes have typed namespaced IDs and stored data. Edges carry explicit stored/evidence/category kind and rationale. Source IDs include message revision; source edges require both returned source metadata and matching evidence. Layout is deterministic, bounded and computed once. Filters derive subgraphs without adding edges. Mount uses AbortController for event cleanup. Category hubs improve orientation but do not claim semantic equivalence. API limits and frontend truncation remain visible.

Trade-offs: this visualizes current evidence without adding graph persistence or vector clustering. A stable 200-node cap keeps SVG interactions responsive; an accessible selector provides a non-spatial alternative. Extraction catalog remains folded to avoid duplication and preserve existing provenance/run details.

## Verification Plan
Use one-worker scoped Vitest, typecheck/build, then host-admin restart on the existing port after verifying process ownership. Inspect actual Chrome page, run read-only RAG query and interact with graph controls. Do not deploy the pending Docker worker changes as part of this feature.

## Node movement follow-up
Use pointer capture on the existing SVG to distinguish node drag from background pan. Convert client coordinates through the inverse SVG screen matrix so zoom and letterboxing are respected. Update the moved node transform and connected edge endpoints directly, keeping other nodes and graph data unchanged. Arrow keys provide an alternative; the separate layout reset restores the initial deterministic positions. Coordinates remain in the mounted view only. No persistent layout store or new dependency is needed.
