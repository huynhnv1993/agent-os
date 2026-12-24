# Implementation Plan: Admin summaries

## Summary

The existing 12 newest excerpts lack context when small talk dominates. Keep one generation per turn and bound the extra local reads.

## Technical Context

Summary detection reuses normalized Vietnamese query terms. A single archive has a larger context budget in message count, with the original 13k character packing target.

## Constitution Check

Use sandboxed, eligible, revision-checked rows and final-only generation. No identifiers or real messages in fixture files.

## Project Structure

ChatEvidence, AdminChat and the existing browser chat module. Keep the existing chat endpoint and source validation.

## Component Design & Contracts

Prefer dated text and explicit reply links with a short window. Keep per-message revisions. Carry summary intent internally. Merge adjacent sources in the rendered answer and link them to that turn only. Extra reads can increase latency and cannot guarantee a complete history.

## Verification Plan

Use scoped Vitest cases, build, Chrome with a deterministic fixture, and the same recent-summary question on approved deployment. Verify that the UI retains opened details when polling.
