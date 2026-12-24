import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { GroupSyncService } from "../src/storage/group-sync-service.js";
import type { HistoricalGroupTextMessage } from "../src/telegram/mtproto-observer.js";

let root: string;
let sandbox: SandboxFs;
let db: GroupMemoryDb;
const chatId = -72001;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "sync-latency-"));
  sandbox = new SandboxFs(root);
  await sandbox.ensureRoot();
  db = new GroupMemoryDb(sandbox);
});
afterEach(async () => {
  vi.restoreAllMocks();
  db.closeAll();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

function page(count: number): HistoricalGroupTextMessage[] {
  return Array.from({ length: count }, (_, i) => ({
    messageId: i + 1, senderUserId: 12, senderName: "@sample", isBot: false,
    text: "Project reference number " + i, createdAt: new Date(Date.UTC(2025, 2, 1, 0, 0, i)).toISOString(),
  }));
}
function history(messages: HistoricalGroupTextMessage[]) {
  const client = {
    isRunning: true,
    fetchGroupHistoryPaginated: vi.fn(async () => ({
      messages, rawScanned: messages.length, pagesFetched: 1, hasMore: false, reachedCutoff: false, nextOffsetId: 1,
    })),
    fetchGroupMediaPaginated: vi.fn(), downloadGroupMessageMedia: vi.fn(),
  };
  return new GroupSyncService({ sandbox, memoryDb: db, getMtproto: () => client });
}

it("persists one month of a page together and makes every signal searchable before sync returns", async () => {
  const messages = page(54);
  const append = vi.spyOn(sandbox, "appendTextFile");
  const sync = history(messages);
  const result = await sync.syncGroupHistory(chatId);
  expect(result).toMatchObject({ imported: 54, transcriptSaved: 54, skipped: 0, highlights: expect.any(Array) });
  expect(result.highlights).toEqual(messages.slice(0, 8).map(m => "[03-01 00:00] @sample: " + m.text));
  const sql = db.getGroupDatabase(chatId);
  expect(sql.prepare("SELECT COUNT(*) n FROM interactions_fts WHERE interactions_fts MATCH 'project'").get()).toEqual({ n: 54 });
  expect(db.search(chatId, "project")).not.toHaveLength(0);
  expect(db.search(-72002, "project")).toHaveLength(0);
  expect(db.listUnembeddedItems(chatId, "fixture")).toEqual([]);
  expect(await sync.syncGroupHistory(chatId)).toMatchObject({ imported: 0, skipped: 54, transcriptSaved: 0 });
  expect(append.mock.calls.filter(([file]) => file.endsWith("interactions-2025-03.jsonl"))).toHaveLength(1);
  db.closeAll();
  expect(db.getGroupDatabase(chatId).prepare("SELECT count(*) n FROM interactions").get()).toEqual({ n: 54 });
});

it("keeps filtering, opt-out, redaction and chronological monthly journals across batches", async () => {
  const messages = page(219);
  messages[0]!.createdAt = "2025-02-28T23:59:59.000Z";
  messages[1]!.senderUserId = 21;
  messages[2]!.isBot = true;
  messages[3]!.text = "ok";
  messages[4]!.text = "  Project   REFERENCE number 5 ";
  messages[6]!.text = "Project reference otp=sample";
  await db.setMemberOptOut(chatId, 21, "Other", true);
  const append = vi.spyOn(sandbox, "appendTextFile");
  const sync = history(messages);
  expect(await sync.syncGroupHistory(chatId)).toMatchObject({ imported: 215, skipped: 4, transcriptSaved: 218 });
  const journals = append.mock.calls.filter(([file]) => file.includes("/interactions-"));
  expect(journals[0]?.[0]).toBe(".bot/groups/m72001/interactions-2025-02.jsonl");
  expect(journals.length).toBeGreaterThan(2);
  expect(journals.length).toBeLessThan(10);
  const rows = journals.flatMap(([, raw]) => raw.trim().split("\n").map(line => JSON.parse(line)));
  expect(rows.map(row => row.question)).toEqual([
    messages[0]!.text, messages[4]!.text.trim(), "Project reference otp=[REDACTED]", ...messages.slice(7).map(m => m.text),
  ]);
  expect(rows.every(r => r.userId === 12 && r.chatId === chatId && r.kind === "signal_msg")).toBe(true);
  expect(rows[2].redacted).toBe(true);
  expect(await db.rebuildFromJsonl(chatId)).toBe(rows.length);
  expect(db.getGroupDatabase(chatId).prepare("SELECT count(*) n FROM interactions_fts").get()).toEqual({ n: rows.length });
});

it("leaves the cursor unchanged and no partial index when a later row in the batch fails", async () => {
  const sql = db.getGroupDatabase(chatId);
  sql.exec("CREATE TEMP TRIGGER fail_second BEFORE INSERT ON interactions WHEN NEW.question='Project reference number 1' BEGIN SELECT RAISE(ABORT, 'test failure'); END");
  const sync = history(page(4));
  await expect(sync.syncGroupHistory(chatId, { mode: "all" })).rejects.toThrow("test failure");
  expect((await sync.getSyncState(chatId)).totalSqliteImported).toBe(0);
  expect(sql.prepare("SELECT count(*) n FROM interactions").get()).toEqual({ n: 0 });
  expect(sql.prepare("SELECT count(*) n FROM interactions_fts").get()).toEqual({ n: 0 });
  expect(sql.isTransaction).toBe(false);
  sql.exec("DROP TRIGGER fail_second");
  expect(await db.rebuildFromJsonl(chatId)).toBe(4);
  expect(await sync.syncGroupHistory(chatId, { mode: "all" })).toMatchObject({ imported: 0, skipped: 4, transcriptSaved: 4 });
});

it("does not index a failed journal write and the next sync can retry", async () => {
  const sync = history(page(3));
  vi.spyOn(sandbox, "appendTextFile").mockRejectedValueOnce(new Error("disk busy"));
  await expect(sync.syncGroupHistory(chatId)).rejects.toThrow("disk busy");
  expect(db.search(chatId, "project")).toHaveLength(0);
  expect(await sync.syncGroupHistory(chatId)).toMatchObject({ imported: 3, transcriptSaved: 3 });
});
