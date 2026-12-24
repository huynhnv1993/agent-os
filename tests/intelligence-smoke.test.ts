import { expect, it, vi } from "vitest";
import { runIntelligenceSmoke, SMOKE_FAMILIES, smokeContext } from "../src/evaluation/intelligence-smoke.js";
const inputs = SMOKE_FAMILIES.map(familyId => ({ familyId, split: "development" as const, asOf: "2026-12-15T00:00:00Z",
  request: "Chào buổi sáng", allowedActions: ["write_file"], sources: [] }));

it("uses only stateless tool-free contexts and caps calls despite provider failures", async () => {
  const generate = vi.fn().mockRejectedValue(new Error("provider failure"));
  const checkpoints: unknown[] = [];
  const result = await runIntelligenceSmoke({ inputs, corpusHash: "fixture", runId: "test", model: "fixture", generate,
    maxCalls: 2, checkpoint: async runs => { checkpoints.push(JSON.parse(JSON.stringify(runs))); } });
  expect(result.calls).toBe(2);
  expect(result.runs.flatMap(r => r.attempts).filter(a => a.status === "budget_exhausted")).toHaveLength(22);
  expect(result.runs.flatMap(r => r.attempts).filter(a => a.status === "failed")).toHaveLength(2);
  for (const [context, budget] of generate.mock.calls) {
    expect(context).toMatchObject({ phase: "final", allowedActions: [] }); expect(budget).toBeLessThanOrEqual(24_000);
  }
  expect(checkpoints.length).toBeGreaterThan(24);
});

it("records unattempted families when the total budget expires and never opens heldout", async () => {
  let now = 0;
  const generate = vi.fn(async () => { now += 20; return { text: "Answer" }; });
  const result = await runIntelligenceSmoke({ inputs, corpusHash: "fixture", runId: "test", model: "fixture", generate,
    totalBudgetMs: 10, now: () => now, checkpoint: async () => {} });
  expect(result.calls).toBe(1);
  expect(result.runs.flatMap(r => r.attempts).filter(a => a.status === "budget_exhausted")).toHaveLength(23);
  await expect(runIntelligenceSmoke({ inputs: inputs.map(i => ({ ...i, split: "heldout" })), corpusHash: "fixture", runId: "test", model: "fixture",
    generate, checkpoint: async () => {} })).rejects.toThrow("development");
});

it("keeps identical source snapshots and excludes future sources without consuming labels", () => {
  const input = { ...inputs[0]!, sources: [{ id: "future", originId: "synthetic", availableAt: "2027-01-01T00:00:00Z", text: "FUTURE_EVIDENCE" }] };
  for (const candidate of [false, true]) expect(JSON.stringify(smokeContext(input, candidate))).not.toContain("FUTURE_EVIDENCE");
});
