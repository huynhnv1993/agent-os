# Plan

Use the existing authenticated loopback console and read-only per-group SQLite adapters. Instrument the actual HybridRagIndex execution with an optional diagnostics sink; default callers retain their result contract. Add a focused diagnostic adapter and renderer rather than extending the main orchestration module. Avatars are fetched through the configured Bot API from an authenticated group/member endpoint, cached in memory only, and constrained to Telegram's fixed host.

Trade-offs: this inspector verifies stored evidence and lexical retrieval without model cost or external publication. Runtime health, stored history and a successful new execution are distinct facts. Avatar visibility is limited by Telegram; no MTProto fallback or privacy bypass is introduced. Recorded cognitive edges are not a social graph or proof of causal truth.
