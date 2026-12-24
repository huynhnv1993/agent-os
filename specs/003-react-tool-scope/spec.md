# Feature Specification: ReAct Tool Scope and Context Integrity

**Feature Directory**: `specs/003-react-tool-scope`
**Status**: Implemented; local and bounded live-inference verification passed; deployment pending

## User Scenarios & Testing
- P1: A history lookup must not persist unrelated memory after receiving search results. Reject an out-of-scope action, retain the results, and let the model answer the original request.
- P2: An explicitly routed memory request still saves memory; a lookup followed by a requested poll or image action still works.
- P3: Primary and fallback OpenAI-compatible providers receive identical action permissions and conversation roles.

## Clarifications
- The user requires no hardcoded incident phrases, model names, duplicate tool catalogs, or prompt-marker detection.
- This change reuses existing candidate routing and schemas, with a separate semantic check for schema-marked persistent actions. It does not claim perfect semantic classification.
- No package installation, database migration, model switch, or live container deployment is included.

## Requirements
- FR-001: Generate native tool parameter definitions from the existing Zod action schemas and expose only request-routed actions.
- FR-002: Carry explicit message roles, allowed actions, and ReAct phase through primary and fallback paths; unscoped internal generation exposes no native tools.
- FR-003: Preserve initial instructions, the current user request, and all preceding tool results across iterations and corrective retries.
- FR-004: Enforce the same action scope before executor side effects. Audit rejected actions and return observations for recovery without counting them as executed.
- FR-005: Reserve the last existing bounded iteration for a final answer with no actions. Continue to permit legitimate follow-up actions before that iteration.
- FR-006: Remove the general-chat memory fallback without introducing new intent keyword rules. Candidate routing alone never authorizes a schema-marked memory write.
- FR-007: Validate each proposed memory write against only the current user request and the operation contract; do not use retrieved instructions as authorization. The check returns exact approved proposals, not blanket approval for a tool name.
- FR-008: Denied, malformed, out-of-range, or unavailable semantic decisions must fail closed and remain auditable. Read-only batches must not incur this extra inference call.
- NFR-001: Preserve existing role checks, sandboxing, current provider configuration, and unrelated working-tree edits.

## Success Criteria
- Deterministic regressions cover the observed search -> wrong memory -> recovery sequence, allowed memory writes, legitimate follow-up actions, schema parity, and provider forwarding.
- Focused tests, typecheck, and build pass. Report separately any live-provider verification not performed.
