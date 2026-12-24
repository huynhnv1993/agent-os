# Implementation Plan: ReAct Tool Scope and Context Integrity

## Summary
Replace inferred provider state with a typed request context and enforce one routed tool scope at both generation and execution.

## Technical Context
TypeScript, Zod 4, Vitest; the existing pipeline supports text JSON envelopes and native calls through an OpenAI-compatible adapter.

## Constitution Check
Preserve sandbox, existing RBAC, audit, and bounded execution. No auth or persistence changes. The repository already supports API/bridge providers despite the older CLI-only constitution wording; this fix preserves that deployed architecture without expanding integrations.

## Project Structure
Small generation-context contract; existing prompt-builder, tool-router, provider adapters, pipeline, and executor. Regression tests extend the current E2E harness.

## Component Design & Contracts
- Router returns typed tool examples and action names; examples remain presentation data, Zod remains the parameter schema authority.
- Prompt builder returns both the existing flattened CLI prompt and explicit system/user messages.
- Generation context carries phase, messages, and allowedActions. Provider exports only generated schemas for allowed actions; final phase and internal calls have no native tools.
- Pipeline preserves message history and passes scope into the executor. Rejections produce auditable observations for correction.
- Executor gate applies equally to native calls and text envelopes, before filesystem or Telegram effects.
- Schema metadata (`requiresExplicitUserIntent`) selects effects requiring a semantic authorization check. The checker receives only the current request and proposed effects in an isolated utility call; exact approved objects are passed to the executor.
- Trade-off: retain current candidate-router heuristics and avoid confirmation UI. Marked writes add one inference call per proposed batch; read-only requests keep the existing path. Model decisions remain probabilistic, with deterministic fail-closed parsing and execution gates.

## Verification Plan
First reproduce provider leakage and executor acceptance with failing focused tests. Then run provider, executor, pipeline, router, prompt, and provider-fallback regressions plus typecheck/build. Use mocked AI/Telegram and temporary storage; do not call live APIs.

For semantic quality, additionally evaluate synthetic requests against the configured inference provider without invoking the executor. Results and limits are recorded in [verification.md](verification.md).
