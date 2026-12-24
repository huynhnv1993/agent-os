import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { aiActionSchema } from "../src/ai/action-schema.js";
import { describeTools } from "../src/ai/tool-discovery.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { GroupHistorySearch } from "../src/storage/history-search.js";
import { readRecentTranscript, readTranscriptEvidence, transcriptSourceRef } from "../src/storage/history-evidence.js";
import { handleIntelligenceAction } from "../src/telegram/actions/intelligence-actions.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "../src/telegram/actions/types.js";

const chatId = -12024;
const date = "2026-12-15";
const transcriptPath = `.bot/groups/m12024/transcript-${date}.jsonl`;
let root: string;
let sandbox: SandboxFs;
let db: GroupMemoryDb;
let history: GroupHistorySearch;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "history-evidence-"));
  sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  db = new GroupMemoryDb(sandbox); history = new GroupHistorySearch(sandbox, db);
});
afterEach(async () => {
  db.closeAll(); vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
const entry = (content: string, extra: Record<string, unknown> = {}) => ({
  chatId, userId: 7, speaker: "Fixture", timestamp: `${date}T03:00:00Z`, content, ...extra,
});
async function seed(rows: unknown[]) {
  const raw = rows.map(row => JSON.stringify(row));
  await sandbox.writeTextFile(transcriptPath, raw.join("\n") + "\n");
  return raw;
}

it("selects whole recent messages by Telegram ID across backfills, replies and duplicate snapshots", async () => {
  const data = Array.from({ length: 110 }, (_, i) => entry("Message " + i, { messageId: i + 1 }));
  await seed([data[109], ...data.slice(20, 109), ...data.slice(0, 20), data[80],
    entry("foreign chat", { chatId: chatId - 1, messageId: 106 }),
    entry("topic", { topicId: 18, messageId: 107 }), entry("unknown")]);
  const window = await readRecentTranscript(sandbox, db, chatId, { before: 106, count: 100 });
  expect(window.messages.map(m => m.id)).toEqual(Array.from({ length: 100 }, (_, i) => i + 6));
  expect(window.messages.at(-1)?.text).toBe("Message 104");
  expect(window.messages[0]?.text).toBe("Message 5");
  expect(window.contiguous).toBe(true);
});

it("excludes other topics, unverified records, conflicts, opted-out senders and history outside the requested window", async () => {
  await db.setMemberOptOut(chatId, 9, "private", true);
  await seed([
    entry("too far", { topicId: 8, messageId: 14 }), entry("earliest", { topicId: 8, messageId: 15 }),
    entry("private", { topicId: 8, messageId: 16, userId: 9 }),
    entry("another topic", { topicId: 9, messageId: 17 }), entry("no topic", { messageId: 18 }),
    entry("revision", { topicId: 8, messageId: 19 }), entry("conflict", { topicId: 8, messageId: 19 }),
    entry("latest", { topicId: 8, messageId: 20 }), entry("replied request", { topicId: 8, messageId: 21 }),
  ]);
  const result = await readRecentTranscript(sandbox, db, chatId, { before: 21, count: 4, topicId: 8 });
  expect(result.messages.map(m => m.text)).toEqual(["earliest", "latest"]);
  expect(result.contiguous).toBe(false);
  expect(result.conflicts).toBe(1);
  expect(result.coverage.omittedUnits).toBe(2);
});

it("applies corrections to the right author and detects withdrawal during generation", async () => {
  const wrong = "Deadline dự kiến là cuối tháng tư.";
  await db.addKnowledgeItems(chatId, [{ topic: "Deadline", questionPattern: "deadline", distilledAnswer: wrong,
    sourceUserId: 7, confidence: 0.9 }]);
  await seed([entry("outside window", { messageId: 8 }), entry(wrong, { messageId: 9 }),
    entry(wrong, { messageId: 10, userId: 8 }), entry("unchanged", { messageId: 11 })]);
  const original = await readRecentTranscript(sandbox, db, chatId, { before: 12, count: 3 });
  expect(original.isCurrent()).toBe(true);
  const correction = await db.recordKnowledgeCorrection(chatId, { topic: "Deadline", wrongClaim: wrong,
    correctFact: "Deadline đã chuyển sang tháng năm.", userId: 7, correctedBy: "Author", isAdmin: false });
  expect(correction.supersededCount).toBe(1);
  expect(original.isCurrent()).toBe(false);
  const next = await readRecentTranscript(sandbox, db, chatId, { before: 12, count: 3 });
  expect(next.messages.map(m => m.id)).toEqual([10, 11]);
  expect(next.isCurrent()).toBe(true);
  await db.setMemberOptOut(chatId, 8, "Participant", true);
  expect(next.isCurrent()).toBe(false);
  const final = await readRecentTranscript(sandbox, db, chatId, { before: 12, count: 3 });
  expect(final.messages.map(m => m.id)).toEqual([11]);
  expect(final.coverage.omittedUnits).toBe(2);
});

it("does not count a malformed record, revive an older revision or conceal a missing slot", async () => {
  await seed([entry("too early", { messageId: 1 }), entry("available", { messageId: 2 }),
    entry("old", { messageId: 3 }), entry("malformed", { messageId: 3, timestamp: "invalid" }),
    entry("malformed", { messageId: 4, speaker: null }), entry("latest", { messageId: 5 })]);
  const result = await readRecentTranscript(sandbox, db, chatId, { before: 6, count: 4 });
  expect(result.messages.map(m => m.id)).toEqual([2, 5]);
  expect(result.coverage.omittedUnits).toBe(2);
  expect(result.coverage.reasons).toContain("malformed_record");
});

it("omits oversized messages intact and avoids treating an incomplete local snapshot as complete", async () => {
  await seed([entry("one", { messageId: 1 }), entry("x".repeat(2000) + " keep suffix", { messageId: 2 }),
    entry("latest", { messageId: 4 })]);
  const data = await readRecentTranscript(sandbox, db, chatId, { before: 5, count: 5, maxBytes: 1024 });
  expect(data.messages.map(m => m.text)).toEqual(["one", "latest"]);
  expect(data.contiguous).toBe(false);
  expect(data.coverage.reasons).toContain("output_budget");
  await expect(readRecentTranscript(sandbox, db, chatId, { before: 0, count: 1 })).rejects.toThrow();
});

it("filters sender and inclusive timezone-aware time before applying the result limit", async () => {
  await seed([
    ...Array.from({ length: 20 }, () => entry("Budget planning", { userId: 8 })),
    entry("Budget planning outside window", { timestamp: `${date}T02:59:59Z` }),
    entry("Budget planning eligible"),
  ]);
  const result = await history.searchEvidence(chatId, "budget", 1, {
    senderUserId: 7, fromTimestamp: `${date}T10:00:00+07:00`, toTimestamp: `${date}T03:00:00Z`,
  });
  expect(result.hits.map(hit => hit.text)).toEqual(["Budget planning eligible"]);
  expect(result.coverage).toMatchObject({ complete: false, scope: "transcripts_only", scannedFiles: 1 });
});

it("reopens the same source across append/restart and rejects stale or cross-chat references", async () => {
  await seed([entry("Lựa chọn ngân sách đã chốt")]);
  const first = await history.searchEvidence(chatId, "ngan sach");
  const sourceRef = first.hits[0]!.sourceRef!;
  await sandbox.appendTextFile(transcriptPath, JSON.stringify(entry("New discussion")) + "\n");
  db.closeAll(); db = new GroupMemoryDb(sandbox); history = new GroupHistorySearch(sandbox, db);
  const reopened = await history.searchEvidence(chatId, "open", 6, { sourceRef });
  expect(reopened.hits.map(hit => ({ sourceRef: hit.sourceRef, text: hit.text })))
    .toEqual([{ sourceRef, text: "Lựa chọn ngân sách đã chốt" }]);
  expect(reopened.coverage).toMatchObject({ replyChain: "unknown", artifacts: "unknown" });
  expect((await history.searchEvidence(-12025, "open", 6, { sourceRef })).hits).toEqual([]);
  await seed([entry("Replacement at the same line")]);
  expect((await history.searchEvidence(chatId, "open", 6, { sourceRef })).coverage.reasons).toContain("source_unavailable");
});

it("returns bounded neighbors only with a known matching topic and never treats them as reply ancestry", async () => {
  const rows = await seed([
    entry("Before", { topicId: 2 }), entry("Anchor budget", { topicId: 2, tgMsgId: 123 }),
    entry("Different topic secret", { topicId: 3 }), entry("After", { topicId: 2 }),
  ]);
  const sourceRef = transcriptSourceRef(chatId, date, 2, rows[1]!);
  const result = await history.searchEvidence(chatId, "open", 6, { sourceRef, topicId: 2, contextRadius: 2 });
  expect(result.hits.map(hit => hit.text)).toEqual(["Anchor budget", "Before", "After"]);
  expect(result.hits[0]!.messageId).toBe(123);
  expect(result.coverage.replyChain).toBe("unknown");
  expect((await history.searchEvidence(chatId, "open", 6, { sourceRef, topicId: 3 })).hits).toEqual([]);
});

it("does not assign a topic to legacy records or expand unknown-topic neighbors", async () => {
  const rows = await seed([entry("Budget anchor"), entry("Budget adjacent")]);
  const sourceRef = transcriptSourceRef(chatId, date, 1, rows[0]!);
  expect((await history.searchEvidence(chatId, "budget", 6, { topicId: 2 })).hits).toEqual([]);
  const result = await history.searchEvidence(chatId, "open", 6, { sourceRef });
  expect(result.hits.map(hit => hit.text)).toEqual(["Budget anchor"]);
  expect(result.coverage.reasons).toContain("topic_metadata_missing");
});

it("applies current corrections and opt-out again when reopening an earlier source", async () => {
  const wrong = "Máy chủ staging chạy cổng 8080.";
  const corrected = "Máy chủ staging chạy cổng 9090.";
  await db.addKnowledgeItems(chatId, [{ topic: "staging", questionPattern: "staging port", distilledAnswer: wrong, sourceUserId: 7, confidence: 0.9 }]);
  const rows = await seed([entry(wrong)]);
  const sourceRef = transcriptSourceRef(chatId, date, 1, rows[0]!);
  const correction = await db.recordKnowledgeCorrection(chatId, { topic: "staging", wrongClaim: wrong, correctFact: corrected,
    userId: 7, correctedBy: "Fixture admin", isAdmin: true });
  expect(correction.savedItem).not.toBeNull();
  const result = await history.searchEvidence(chatId, "open", 6, { sourceRef });
  expect(JSON.stringify(result)).not.toContain(wrong);
  expect(result.hits[0]!.text).toContain("superseded");
  await db.setMemberOptOut(chatId, 7, "Fixture", true);
  expect((await history.searchEvidence(chatId, "open", 6, { sourceRef })).hits).toEqual([]);
});

it("preserves a trailing negation or omits the whole unit under a UTF-8 output budget", async () => {
  const long = "Ngân sách phân tích ".repeat(90) + " KHÔNG áp dụng production.";
  await seed([entry(long)]);
  const complete = await history.searchEvidence(chatId, "ngân sách", 6, { senderUserId: 7 });
  expect(complete.hits[0]!.text).toBe(long);
  const small = await history.searchEvidence(chatId, "ngân sách", 6, { senderUserId: 7, maxBytes: 1024 });
  expect(small.hits).toEqual([]);
  expect(small.coverage.omittedUnits).toBe(1);
  expect(Buffer.byteLength(JSON.stringify(small))).toBeLessThanOrEqual(1024);
  const legacy = await history.searchEvidence(chatId, "ngân sách");
  expect(legacy.hits[0]!.text).toBe(long);
  expect(legacy.coverage.scanMetrics).toBe("unavailable");
  // The existing /history UI keeps its short excerpt contract.
  expect((await history.search(chatId, "ngân sách"))[0]!.text).toHaveLength(320);
});

it("does not return neighbors when the source anchor cannot fit in the output budget", async () => {
  const rows = await seed([entry("Budget ".repeat(800), { topicId: 2 }), entry("Short neighbor", { topicId: 2 })]);
  const result = await history.searchEvidence(chatId, "open", 6, {
    sourceRef: transcriptSourceRef(chatId, date, 1, rows[0]!), maxBytes: 1024,
  });
  expect(result.hits).toEqual([]);
  expect(result.coverage.omittedUnits).toBe(2);
});

it("selects the requested UTC date window before the file scan cap", async () => {
  for (let day = 1; day <= 31; day++) {
    await sandbox.writeTextFile(`.bot/groups/m12024/transcript-2027-01-${String(day).padStart(2, "0")}.jsonl`,
      JSON.stringify(entry("Budget newer unrelated")));
  }
  await seed([entry("Budget older requested")]);
  const result = await history.searchEvidence(chatId, "budget", 6, {
    fromTimestamp: `${date}T00:00:00Z`, toTimestamp: `${date}T23:59:59Z`,
  });
  expect(result.hits.map(hit => hit.text)).toEqual(["Budget older requested"]);
  expect(result.coverage.scannedFiles).toBe(1);
});

it("reports a bounded scan and does not mistake malformed or missing metadata for matching evidence", async () => {
  await sandbox.writeTextFile(transcriptPath, ["broken", "null", "[]", JSON.stringify({ content: 42 }),
    JSON.stringify(entry("Budget unknown sender", { userId: undefined })), JSON.stringify(entry("Budget correct"))].join("\n"));
  const result = await history.searchEvidence(chatId, "budget", 6, { senderUserId: 7 });
  expect(result.hits.map(hit => hit.text)).toEqual(["Budget correct"]);
  expect(result.coverage.reasons).toContain("malformed_record");
  const constrainedSandbox = new SandboxFs(root, 10);
  const unreadable = await readTranscriptEvidence(constrainedSandbox, db, chatId, "budget", 6, { senderUserId: 7 });
  expect(unreadable).toMatchObject({ hits: [], coverage: { complete: false, reasons: ["bounded_local_snapshot", "unreadable_file"] } });
});

it("caps scanned rows and reports the missing coverage", async () => {
  await sandbox.writeTextFile(transcriptPath, "null\n".repeat(10_001) + JSON.stringify(entry("Budget after scan cap")));
  const result = await history.searchEvidence(chatId, "budget", 6, { senderUserId: 7 });
  expect(result.hits).toEqual([]);
  expect(result.coverage).toMatchObject({ scannedLines: 10_000, complete: false });
  expect(result.coverage.reasons).toContain("scan_budget");
});

it("rejects invalid filters and a disabled store without raw-file fallback", async () => {
  await seed([entry("Budget private")]);
  await expect(history.searchEvidence(chatId, "budget", 6, { fromTimestamp: "yesterday" })).rejects.toThrow("ISO");
  await expect(history.searchEvidence(chatId, "budget", 6, { fromTimestamp: `${date}T04:00:00Z`, toTimestamp: `${date}T03:00:00Z` })).rejects.toThrow("window");
  const disabled = new GroupMemoryDb(sandbox, { isGroupAllowed: () => false });
  const readSpy = vi.spyOn(sandbox, "readTextFile");
  await expect(new GroupHistorySearch(sandbox, disabled).searchEvidence(chatId, "budget", 6, { senderUserId: 7 })).rejects.toThrow("disabled");
  expect(readSpy).not.toHaveBeenCalled(); disabled.closeAll();
});

it("exposes structured fields through discovery and passes executor topic scope to the real reader", async () => {
  await seed([entry("Budget correct topic", { topicId: 2 }), entry("Budget other topic", { topicId: 3 })]);
  const action = aiActionSchema.parse({ type: "search_history", query: "budget", senderUserId: 7 });
  const state = { lines: [], observations: [], isAdmin: false } as unknown as ActionMutableState;
  const log = vi.fn();
  await handleIntelligenceAction(action as Extract<typeof action, { type: "search_history" }>,
    { chatId, topicId: 2, userId: 7, role: "member" } as ActionExecutionContext,
    { historySearch: history, audit: { log } } as unknown as ActionHandlerDeps, state);
  const output = JSON.parse(state.observations[0]!.output);
  expect(output.hits.map((hit: { text: string }) => hit.text)).toEqual(["Budget correct topic"]);
  expect(state.lines).toEqual([]);
  expect(log).toHaveBeenCalledOnce();
  const schema = JSON.parse(describeTools(["search_history"]))[0];
  expect(schema.properties).toHaveProperty("sourceRef");
  expect(schema.properties).not.toHaveProperty("topicId");
});
