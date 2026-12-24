# Implementation plan

## Summary and clarification
A profile image does not verify a face. Keep retrieval deterministic and separate from text inference. Use a concrete admin group to avoid guessing between accounts. On Telegram use explicit group requests and permit reply targeting when the request supplies no name.

## Technical context and constitution
Reuse the scoped roster, source checks, opt-outs, existing Bot API permissions and delivery receipt store. No schema, authentication or configuration changes. No extra library.

## Component design and verification
Use a shared matcher, separate read and send paths, scope-bound admin rendering, isolated fake Telegram tests, browser checks and a narrow image overlay. Check against the pinned Spec 034 base.

## Telegram profile availability
Both live Bot API profile lookups returned no photo. Offer single-use member confirmation. Keep callbacks in memory, use existing pending consent receipts and block replay after decline or expiry.

After approval, prefer the sender of a verified message in the connected account's group. Use the replied-to message when available, otherwise use recent sender metadata from that account's archive. Read only the current profile photo. An invalid or protected source must stop the lookup. A direct user lookup remains available when no message is known. Callback updates must bypass the passive listener to avoid attributing a bot prompt to the person clicking it.
