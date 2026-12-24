# Implementation Plan

## Summary
Extend the direct member lookup grammar for short requests and handle incomplete profile labels. Keep the frontend usability work in Spec 036.

## Technical Context
The Telegram pipeline and owner console share the Vietnamese matcher. Accent folding can turn an image noun into a pronoun. The interactive bot already has group, membership and publication checks.

## Constitution Check
Retain sandbox and publishing rules. No new action, model prompt, package, schema, connection or default settings.

## Project Structure
Use the existing shared matcher and the scoped admin resolver. Keep test fixtures separate from real Telegram.

## Component Design & Contracts
Constrain the new form to explicit photo words after a request verb. Ignore the optional suffix “trong nhóm này” and preserve other scope words. Preserve Vietnamese surnames and distinguish demonstratives like “đó” before stripping accent marks. Resolve a missing name from a known handle. Do not add an external lookup or infer identity from a face.

## Verification Plan
Run the focused parser and group pipeline cases first. Then run the affected console and workflow suites, compile and test in Chrome with synthetic archives. Keep Telegram sends simulated. Require approval before replacing the running container.
