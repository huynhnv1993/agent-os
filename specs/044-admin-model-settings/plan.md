# Implementation Plan — Model settings

## Summary
The owner needs to switch chat providers on the existing configuration screen. A read-only startup snapshot and one provider constructed at boot currently prevent this.

## Clarifications
One global selection covers inference, including background AI work and visual review. Image generation, embeddings, CLI configuration and Telegram authentication stay separate. An override supersedes tier and group routing until reset. Only the console embedded in the bot can activate it. A separate development console must say why it cannot change a running bot.

## Technical Context
The bot and console share a process. Reuse CliModelProvider, existing role-based prompts, schema validation, sandbox paths and console protections. No new dependencies, migrations or edits to environment files.

## Constitution Check
Only a local owner can configure endpoints. No model-facing action, executable or shell settings. Pin public HTTPS destinations, deny redirects, and allow explicit local proxy hosts. Use one encrypted settings record and a private random local key in protected sandbox metadata. Possession of the entire workspace permits recovery, so keep that directory private. Record only action and provider in audit.

## Project Structure
AI adapters serve Gemini generateContent and OpenAI chat completions. The admin service owns draft validation, verification, persistence and reset. The editor uses the current navigation and theme.

## Component Design & Contracts
GET /api/config returns startup settings and a safe view of active and available models. POST /api/config/model accepts a strict list, test, apply or reset payload. List uses the same provider and endpoint key binding as test. It requests up to 1,000 IDs from the provider's models resource with a deadline of 10 seconds. Manual entry remains available. Test makes a bounded text call with no tools, stores a short-lived candidate in memory, and returns a receipt tied to the current revision. Apply consumes that receipt after persisting the validated record. Reset clears saved overrides. No network probe at boot. Pin in-progress Telegram and admin chat turns and never reroute internal image generation. A corrupt record blocks inference until the owner resets or verifies a replacement. Read the current route for provider diagnostics, including after a live change.

## Verification Plan
Check type safety, build, focused Vitest coverage, an HTTP probe against a synthetic local provider and responsive browser flows. Do not deploy or send Telegram messages without authorization.
