import { describe, expect, it } from "vitest";
import type { LearningSource } from "../src/ai/learning-admission.js";
import { summarizeResearchEvidence } from "../src/ai/research-evidence.js";

const chatId = -100;
const result = { tool: "fetch_url", status: "success" as const };
const source = (url: string, content: string, index = 0): LearningSource => ({ chatId, sourceRef: url, content,
  kind: "document", status: "success", tool: { name: "fetch_url", resultIndex: index } });

describe("Fetched source accounting", () => {
  it("groups copied excerpts across URLs without claiming independent corroboration", () => {
    const summary = summarizeResearchEvidence(chatId, [source("https://a.test/report#one", "Số liệu kỳ 1: 42."),
      source("https://b.test/copy", "Số liệu   kỳ 1: 42.", 1)], [result, result]);
    expect(summary).toMatchObject({ successfulAttempts: 2, independence: "unverified", claimPeriods: "unverified",
      sourceGroups: [{ urls: ["https://b.test/copy", "https://a.test/report"], duplicateReasons: ["identical_excerpt"], differingExcerpts: false }] });
  });

  it("merges transitive duplicates and labels differing excerpts without inferring a contradiction", () => {
    const summary = summarizeResearchEvidence(chatId, [source("https://a.test/report", "Period one"), source("https://b.test/report", "Period two", 1),
      source("https://a.test/report#part", "Period two", 2)], [result, result, result]);
    expect(summary?.sourceGroups).toHaveLength(1);
    expect(summary?.sourceGroups[0]).toMatchObject({ duplicateReasons: ["identical_excerpt", "same_url"], differingExcerpts: true });
  });

  it("keeps different query periods separate and leaves independence unknown", () => {
    const summary = summarizeResearchEvidence(chatId, [source("https://a.test/report?period=1", "Period one: 42"),
      source("https://a.test/report?period=2", "Period two: 50", 1)], [result, result]);
    expect(summary?.sourceGroups).toHaveLength(2);
    expect(summary?.independence).toBe("unverified");
    expect(summary?.guidance).toContain("reporting period");
  });

  it("does not count failed, cross-scope, snippet, or mismatched tool records as fetched evidence", () => {
    const good = source("https://a.test/report", "A read page");
    const candidates: LearningSource[] = [{ ...good, chatId: -200 }, { ...good, status: "failed" },
      { ...good, tool: { name: "web_search", resultIndex: 0 } }, { ...good, tool: { name: "fetch_url", resultIndex: 4 } },
      source("https://a.test/failed", "Failed page", 1), source("https://name:fixture@a.test/report", "Credential source")];
    expect(summarizeResearchEvidence(chatId, candidates, [result, { ...result, status: "failed" }])).toMatchObject({
      fetchedAttempts: 2, successfulAttempts: 1, failedOrUnknownAttempts: 1, sourceGroups: [],
    });
  });

  it("reports all-failed research and adds no accounting for search-only turns", () => {
    expect(summarizeResearchEvidence(chatId, [], [{ ...result, status: "failed" }, { ...result, status: "unknown" }])).toMatchObject({
      successfulAttempts: 0, failedOrUnknownAttempts: 2, sourceGroups: [],
    });
    expect(summarizeResearchEvidence(chatId, [], [{ tool: "web_search", status: "success" }])).toBeUndefined();
  });

  it("bounds retained references and reports omissions", () => {
    const sources = Array.from({ length: 30 }, (_, index) => source(`https://a.test/${index}/${"x".repeat(500)}`, `Page ${index}`, index));
    const summary = summarizeResearchEvidence(chatId, sources, sources.map(() => result))!;
    expect(summary.omittedSources).toBeGreaterThan(0);
    expect(summary.successfulAttempts).toBe(30);
    expect(Buffer.byteLength(JSON.stringify(summary), "utf8")).toBeLessThan(10000);
  });
});
