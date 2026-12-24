import { describe, expect, it } from "vitest";
import { computeItemStatistics } from "../src/ai/item-statistics.js";
import type { DomainObservationRecord } from "../src/storage/analytics-engine-db.js";

const row = (date: string, numbers: string[], overrides: Partial<DomainObservationRecord> = {}): DomainObservationRecord => ({
  id: date, domain: "fixture_pool", entityKey: "default", obsDate: date, metrics: { numbers },
  validated: true, createdAt: date, sourceUrl: `https://example.test/${date}`, ...overrides,
});
const request = { items: ["07", "91"], windowDays: 3, cutoffDate: "2030-01-03" };
describe("requested item calendar statistics", () => {
  it("counts duplicate occurrences separately from hit days, using one cutoff and older gap evidence", () => {
    const result = computeItemStatistics([
      row("2030-01-04", ["91"]), row("2030-01-02", ["07", "07"]),
      row("2030-01-03", ["99"]), row("2029-12-31", ["91"]), row("2030-01-01", ["07"]),
    ], request);
    expect(result).toMatchObject({ startDate: "2030-01-01", cutoffDate: request.cutoffDate, observedDays: 3, missingDates: [], complete: true,
      rows: [
        { item: "07", occurrences: 3, daysWithHits: 2, frequencyComplete: true, observedLastSeenDate: "2030-01-02", lastSeenDate: "2030-01-02", gapDays: 1, gapDaysAtLeast: 1, gapExact: true },
        { item: "91", occurrences: 0, daysWithHits: 0, frequencyComplete: true, observedLastSeenDate: "2029-12-31", lastSeenDate: "2029-12-31", gapDays: 3, gapDaysAtLeast: 3, gapExact: true },
      ] });
    expect(result.sourceUrls).not.toContain("https://example.test/2030-01-04");
  });
  it("reports only a continuous lower bound when a day is missing", () => {
    const result = computeItemStatistics([row("2030-01-01", ["07"]), row("2030-01-03", ["99"])], request);
    expect(result).toMatchObject({ complete: false, missingDates: ["2030-01-02"], rows: [
      { item: "07", occurrences: 1, frequencyComplete: false, observedLastSeenDate: "2030-01-01", lastSeenDate: null, gapDays: null, gapDaysAtLeast: 1, gapExact: false },
      { item: "91", occurrences: 0, frequencyComplete: false, lastSeenDate: null, gapDays: null, gapDaysAtLeast: 1, gapExact: false },
    ] });
  });
  it("deduplicates matching observations, but excludes conflicting or invalid dates", () => {
    const result = computeItemStatistics([
      row("2030-01-01", ["07"]), row("2030-01-01", ["07"]),
      row("2030-01-02", ["07"]), row("2030-01-02", ["91"]),
      row("2030-01-03", ["07"], { validated: false }), row("2030-02-30", ["07"]),
    ], request);
    expect(result).toMatchObject({ observedDays: 1, conflictingDates: ["2030-01-02"], missingDates: ["2030-01-03", "2030-01-02"],
      rows: [{ item: "07", occurrences: 1, gapDays: null, gapDaysAtLeast: 0 }, { item: "91", occurrences: 0, gapDays: null, gapDaysAtLeast: 0 }] });
  });
  it("does not claim exact absence for an item unseen in complete available history", () => {
    const result = computeItemStatistics([row("2030-01-01", ["07"]), row("2030-01-02", ["07"]), row("2030-01-03", ["07"])], request);
    expect(result.rows[1]).toEqual({ item: "91", occurrences: 0, daysWithHits: 0, frequencyComplete: true, observedLastSeenDate: null, lastSeenDate: null, gapDays: null, gapDaysAtLeast: 3, gapExact: false });
    expect(result.complete).toBe(false);
  });
  it("rejects impossible calendar dates", () => {
    expect(() => computeItemStatistics([], { ...request, cutoffDate: "2030-02-30" })).toThrow();
  });
});
