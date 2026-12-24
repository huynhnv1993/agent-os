import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadAccountArchiveConfig } from "../src/config/account-archive.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AccountArchiveStore, type ArchivedVersion } from "../src/storage/account-archive-store.js";
import { AccountArchiveService, ArchiveDeferredError } from "../src/storage/account-archive-service.js";
import type { ArchiveEvent, ArchiveGroup, ArchiveMessage, ArchiveSource } from "../src/storage/account-archive-types.js";

const dirs: string[] = [];
const runners: AccountArchiveService[] = [];
afterEach(async () => {
  for (const runner of runners.splice(0)) await runner.stop();
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});
async function sandbox(): Promise<SandboxFs> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "account-archive-"));
  dirs.push(root);
  const sandbox = new SandboxFs(root);
  await sandbox.ensureRoot();
  return sandbox;
}
function message(id: number, overrides: Partial<ArchiveMessage> = {}): ArchiveMessage {
  return { chatId: -1001, messageId: id, text: `message ${id}`, date: "2026-12-15T00:00:00.000Z",
    outgoing: false, raw: { id }, ...overrides };
}
function attachment(id: number, sizeBytes = 6): ArchiveMessage {
  return message(id, { media: { key: `doc:${id}`, kind: "document", fileName: "../../payload.exe",
    sizeBytes, downloadable: true, protected: false } });
}
class FakeSource implements ArchiveSource {
  public records: ArchiveMessage[] = [];
  public listed: ArchiveGroup[] = [{ chatId: -1001, title: "A", protected: false }];
  public handler: ((e: ArchiveEvent) => void) | undefined;
  public accountId = async () => "123";
  public groups = vi.fn(async () => this.listed);
  public history = vi.fn(async (chatId: number, o: { offsetId: number; minId: number; limit: number }) =>
    this.records.filter(m => m.chatId === chatId && m.messageId > o.minId && (!o.offsetId || m.messageId < o.offsetId))
      .sort((a, b) => b.messageId - a.messageId).slice(0, o.limit));
  public media = vi.fn(async function* () { yield Buffer.from("abc"); yield Buffer.from("def"); });
  public subscribe(handler: (e: ArchiveEvent) => void) { this.handler = handler; return () => { this.handler = undefined; }; }
}
async function runner(source: FakeSource, storage: SandboxFs, allowed = (_id: number) => true,
  config = loadAccountArchiveConfig({ ACCOUNT_ARCHIVE_PAGE_SIZE: "2" })) {
  const service = new AccountArchiveService(source, storage, config, allowed);
  await service.start(false);
  runners.push(service);
  return service;
}

describe("isolated account archive storage", () => {
  it("preserves full text and provenance, deduplicates replays and retains ordered revisions", async () => {
    const storage = await sandbox();
    const store = new AccountArchiveStore(storage, "123", 0);
    const original = message(10, { text: "  " + "tri thức ".repeat(1500) + "\n", outgoing: true, topicId: 2, replyToMessageId: 9 });
    await store.saveMessage(original);
    await store.saveMessage(original);
    const edited = { ...original, text: "Đã sửa https://example.org", editedAt: "2026-12-15T01:00:00.000Z" };
    await store.saveMessage(edited);
    await store.saveMessage(original);
    const dir = `${store.group(-1001)}/messages/10`;
    const current = await store.read<ArchivedVersion | null>(`${dir}/current.json`, null);
    expect(current?.message).toEqual(edited);
    expect(current?.analysis).toMatchObject({ mode: "local-statistics", semanticAnalysis: false,
      links: ["https://example.org"], mediaContentAnalyzed: false });
    const versions = await fs.readdir(await storage.resolveSafePath(`${dir}/versions`));
    expect(versions).toHaveLength(2);
    const saved = await Promise.all(versions.map(p => store.read<ArchivedVersion | null>(`${dir}/versions/${p}`, null)));
    expect(saved.map(r => r?.message.text)).toContain(original.text);
    await store.markDeleted(-1001, [10]);
    await store.saveMessage(edited);
    expect(await store.read(`${dir}/deleted.json`, null)).toMatchObject({ messageId: 10, contentRetained: true });
    expect(await storage.exists(".bot/groups")).toBe(false);
    await expect(storage.assertNotInternalPath(dir)).rejects.toThrow();
  });

  it("separates matching IDs across groups/accounts and fails closed on writer contention", async () => {
    const storage = await sandbox();
    const first = new AccountArchiveStore(storage, "123", 0);
    const second = new AccountArchiveStore(storage, "456", 0);
    await first.acquire();
    await expect(new AccountArchiveStore(storage, "123", 0).acquire()).rejects.toMatchObject({ code: "EEXIST" });
    await second.acquire();
    await first.saveMessage(message(1));
    await first.saveMessage(message(1, { chatId: -1002, text: "second group" }));
    await second.saveMessage(message(1, { text: "second account" }));
    expect(await first.read(`${first.group(-1001)}/messages/1/current.json`, null)).toMatchObject({ message: { text: "message 1" } });
    expect(await first.read(`${first.group(-1002)}/messages/1/current.json`, null)).toMatchObject({ message: { text: "second group" } });
    expect(await second.read(`${second.group(-1001)}/messages/1/current.json`, null)).toMatchObject({ message: { text: "second account" } });
    await first.release(); await second.release();
    await first.acquire(); await first.release();
  });

  it("rejects invalid IDs and a junction that escapes the sandbox", async () => {
    const storage = await sandbox();
    expect(() => new AccountArchiveStore(storage, "../123", 0)).toThrow();
    const store = new AccountArchiveStore(storage, "123", 0);
    expect(() => store.group(123)).toThrow();
    const outside = await sandbox();
    await storage.makeDir(`${store.root}/groups`);
    await fs.symlink(outside.rootDir, await storage.resolveSafePath(store.group(-1001)), "junction");
    await expect(store.saveMessage(message(1))).rejects.toThrow(/symlink|junction/);
    expect(await fs.readdir(outside.rootDir)).toEqual([]);
  });
});

describe("archive loop and recovery", () => {
  it("defers a manual pull while a background pass owns the collector, then resumes", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    let release!: () => void, entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    source.groups.mockImplementationOnce(async () => { entered(); await held; return source.listed; });
    const service = await runner(source, storage);
    const background = service.runCycle(); await started;
    try {
      await expect(service.pullGroup(-1001, "123")).rejects.toMatchObject({reason:"collector_busy",retryAt:expect.any(Number)});
      expect(source.groups).toHaveBeenCalledTimes(1);
    } finally { release(); await background; }
    await expect(service.pullGroup(-1001, "123")).resolves.toMatchObject({historyComplete:true});
    expect(source.groups).toHaveBeenCalledTimes(2);
  });
  it("defers manual pulls during a flood wait without repeating Telegram requests", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    let now = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => now);
    source.groups.mockRejectedValueOnce(new Error("FLOOD_WAIT_60"));
    const service = await runner(source, storage);
    await expect(service.pullGroup(-1001, "123")).rejects.toEqual(new ArchiveDeferredError(now + 60000));
    await expect(service.pullGroup(-1001, "123")).rejects.toMatchObject({ retryAt: now + 60000 });
    expect(source.groups).toHaveBeenCalledTimes(1);
    now += 60001;
    await expect(service.pullGroup(-1001, "123")).resolves.toMatchObject({ historyComplete: true });
    expect(source.groups).toHaveBeenCalledTimes(2);
  });

  it("manual pull executes scoped collection and saves media through the existing writer", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    source.listed.push({ chatId: -1002, title: "Other", protected: false });
    source.records = [attachment(1), message(2, { chatId: -1002 })];
    const service = await runner(source, storage, id => id !== -1003);
    await expect(service.pullGroup(-1003, "123")).rejects.toThrow("ARCHIVE_GROUP_DENIED");
    await expect(service.pullGroup(-1001, "456")).rejects.toThrow("ARCHIVE_ACCOUNT_MISMATCH");
    const result = await service.pullGroup(-1001, "123");
    expect(result).toMatchObject({ historyComplete: true, messagesProcessed: 1, mediaSaved: 1, mediaPending: 0 });
    expect(source.history.mock.calls.every(([id]) => id === -1001)).toBe(true);
    expect(await storage.exists(service.store!.group(-1002))).toBe(false);
    expect((await service.store!.jobs(-1001, "", 100)).jobs).toMatchObject([{ status: "saved", bytes: 6 }]);
  });

  it("services existing media before slow history consumes the next pass budget", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    source.records = [attachment(1), message(2), message(3)];
    const service = await runner(source, storage);
    await service.store!.saveMessage(attachment(1));
    await service.store!.write(`${service.store!.group(-1001)}/checkpoint.json`, {
      historyOffset: 2, historyComplete: false, caughtUpThrough: 3, catchupOffset: 0,
      catchupHead: 0, mediaScanAfter: "", nextPage: "history",
    });
    const now = Date.now(); let clock = now;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    source.history.mockImplementation(async () => { clock += 180000; return []; });
    await service.pullGroup(-1001, "123");
    expect(source.media).toHaveBeenCalledTimes(1);
    expect((await service.store!.jobs(-1001, "", 100)).jobs).toMatchObject([{ status: "saved" }]);
  });

  it("backfills without the bot, resumes after restart, and catches all offline messages despite a newer live event", async () => {
    const storage = await sandbox();
    const source = new FakeSource();
    source.records = [1, 2, 3, 4, 5, 6].map(id => message(id));
    const first = await runner(source, storage);
    await first.runCycle();
    expect(await first.store!.read(`${first.store!.group(-1001)}/checkpoint.json`, {})).toMatchObject({ historyOffset: 3, caughtUpThrough: 6 });
    await first.stop();
    source.records.push(...[7, 8, 9, 10, 11, 12].map(id => message(id)));
    const second = await runner(source, storage);
    await second.runCycle();
    source.handler?.({ kind: "message", message: message(20, { outgoing: true }) });
    for (let i = 0; i < 4; i++) await second.runCycle();
    await second.drain();
    const group = second.store!.group(-1001);
    expect(await second.store!.read(`${group}/checkpoint.json`, {})).toMatchObject({ historyComplete: true, caughtUpThrough: 12 });
    const saved = await fs.readdir(await storage.resolveSafePath(`${group}/messages`));
    expect(saved.map(Number).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20]);
  });

  it("does not write or fetch disabled groups; applies the policy again for live events", async () => {
    const storage = await sandbox();
    const source = new FakeSource();
    source.listed.push({ chatId: -1005900104310, title: "excluded", protected: false });
    source.records = [message(1), message(2, { chatId: -1005900104310 })];
    const denied = new Set([-1005900104310]);
    const service = await runner(source, storage, id => !denied.has(id));
    await service.runCycle();
    source.handler?.({ kind: "message", message: message(3, { chatId: -1005900104310 }) });
    denied.add(-1001);
    source.handler?.({ kind: "message", message: message(4) });
    await service.drain();
    expect(source.history.mock.calls.every(([id]) => id === -1001)).toBe(true);
    expect(await storage.exists(service.store!.group(-1005900104310))).toBe(false);
    expect(await storage.exists(`${service.store!.group(-1001)}/messages/4`)).toBe(false);
  });

  it("never advances a page cursor past an unsuccessful durable write", async () => {
    const storage = await sandbox();
    const source = new FakeSource(); source.records = [1, 2, 3].map(id => message(id));
    const service = await runner(source, storage);
    const save = vi.spyOn(service.store!, "saveMessage").mockRejectedValueOnce(new Error("ARCHIVE_TEST_WRITE_FAILURE"));
    await service.runCycle();
    const base = service.store!.group(-1001);
    expect(await storage.exists(`${base}/checkpoint.json`)).toBe(false);
    save.mockRestore();
    await service.runCycle();
    expect(await service.store!.read(`${base}/checkpoint.json`, {})).toMatchObject({ historyOffset: 1 });
  });

  it("refuses malformed history pages and corrupt checkpoints instead of skipping data", async () => {
    const storage = await sandbox();
    const source = new FakeSource();
    source.history.mockResolvedValueOnce([message(10, { chatId: -9999 })]);
    const service = await runner(source, storage);
    await service.runCycle();
    expect(await storage.exists(service.store!.group(-9999))).toBe(false);
    const cp = `${service.store!.group(-1001)}/checkpoint.json`;
    await fs.writeFile(await storage.resolveSafePath(cp), "{invalid");
    await service.runCycle();
    expect(await fs.readFile(await storage.resolveSafePath(cp), "utf8")).toBe("{invalid");
    await fs.writeFile(await storage.resolveSafePath(cp), "{}");
    await service.runCycle();
    expect(await service.store!.read(`${service.store!.group(-1001)}/error.json`, {})).toMatchObject({ code: "ARCHIVE_INVALID_CHECKPOINT" });
  });

  it("keeps scoped tombstones and reports unscoped deletions without guessing another group", async () => {
    const storage = await sandbox();
    const source = new FakeSource(); source.records = [message(1)];
    const service = await runner(source, storage);
    await service.runCycle();
    source.handler?.({ kind: "delete", chatId: -1001, messageIds: [1] });
    source.handler?.({ kind: "unscoped-delete" });
    source.handler?.({ kind: "delete", chatId: -9999, messageIds: [1] });
    await service.runCycle();
    expect(await storage.exists(`${service.store!.group(-1001)}/messages/1/deleted.json`)).toBe(true);
    expect(await storage.exists(service.store!.group(-9999))).toBe(false);
    expect(await service.store!.read(`${service.store!.root}/status.json`, {})).toMatchObject({ unscopedDeletes: 1 });
  });

  it("honors flood waits across restart without a sleep loop", async () => {
    const storage = await sandbox();
    const source = new FakeSource();
    source.history.mockRejectedValueOnce(Object.assign(new Error("FLOOD_WAIT_300"), { seconds: 300 }));
    const first = await runner(source, storage);
    await first.runCycle(); await first.stop();
    const count = source.groups.mock.calls.length;
    const second = await runner(source, storage);
    await second.runCycle();
    expect(source.groups.mock.calls.length).toBe(count);
    expect(await second.store!.read(`${second.store!.root}/status.json`, {})).toMatchObject({ retryAt: expect.any(Number) });
  });

  it("serializes overlapping cycles and exposes bounded queue loss", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    const service = await runner(source, storage);
    const cycle = service.runCycle();
    expect(service.runCycle()).toBe(cycle);
    await cycle;
    // Queue behavior uses a controlled sink; disk durability is exercised by the recovery tests.
    const save = vi.spyOn(service.store!, "saveMessage").mockResolvedValue();
    for (let i = 0; i < 515; i++) source.handler?.({ kind: "message", message: message(1) });
    await service.drain(); await service.runCycle();
    expect(save).toHaveBeenCalledTimes(512);
    expect(await service.store!.read(`${service.store!.root}/status.json`, {})).toMatchObject({ liveFailures: 3, lastError: "ARCHIVE_LIVE_QUEUE_FULL" });
  });

  it("stops on revoked authorization and persists a content-free run record", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    source.groups.mockRejectedValueOnce(new Error("SESSION_REVOKED"));
    const service = await runner(source, storage); await service.runCycle();
    await service.runCycle();
    expect(source.groups).toHaveBeenCalledTimes(1);
    expect(source.handler).toBeUndefined();
    const status = await service.store!.read(`${service.store!.root}/status.json`, {});
    expect(status).toMatchObject({ stopped: true, lastError: "ARCHIVE_AUTHORIZATION_LOST" });
    const log = await fs.readdir(await storage.resolveSafePath(`${service.store!.root}/runs`));
    expect(log).toHaveLength(1);
    expect(await service.store!.read(`${service.store!.root}/runs/${log[0]}`, {})).toEqual(status);
  });

  it("rotates groups so one busy group cannot exhaust every media cycle", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    source.listed.push({ chatId: -1002, title: "B", protected: false });
    source.records = [attachment(1), attachment(2), { ...attachment(1), chatId: -1002 }];
    const service = await runner(source, storage, () => true, { ...loadAccountArchiveConfig({}), mediaFilesPerCycle: 1 });
    await service.runCycle(); await service.runCycle();
    expect(source.media.mock.calls.map(call => call[0])).toEqual([-1001, -1002]);
  });

  it("resumes with the next unvisited group after the soft time budget is exhausted", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    source.listed = Array.from({ length: 6 }, (_, i) => ({ chatId: -1001 - i, title: "fixture", protected: false }));
    const config = { ...loadAccountArchiveConfig({}), groupsPerCycle: 5 };
    let now = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => now);
    source.history.mockImplementation(async chatId => { now += config.cycleMs; return [message(1, { chatId })]; });
    const service = await runner(source, storage, () => true, config);
    for (let i = 0; i < 3; i++) await service.runCycle();
    expect(source.history.mock.calls.map(call => call[0])).toEqual([-1001, -1002, -1003]);
  });
});

describe("archive media quarantine", () => {
  it("streams media to generated binary paths and repairs missing files without repeating raw history", async () => {
    const storage = await sandbox(); const source = new FakeSource(); source.records = [attachment(1)];
    const service = await runner(source, storage); await service.runCycle();
    const jobs = await service.store!.jobs(-1001, "", 100);
    expect(jobs.jobs).toHaveLength(1);
    const job = jobs.jobs[0]!;
    expect(job).toMatchObject({ status: "saved", bytes: 6, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(job.path).toMatch(/\/media\/1-[a-f0-9]+\.bin$/);
    expect(await fs.readFile(await storage.resolveSafePath(job.path!), "utf8")).toBe("abcdef");
    await fs.unlink(await storage.resolveSafePath(job.path!));
    await fs.writeFile(await storage.resolveSafePath(`${job.path}.part`), "crashed download");
    await service.runCycle();
    expect(source.media).toHaveBeenCalledTimes(2);
    expect(await storage.exists(job.path!)).toBe(true);
    expect(await storage.exists(`${job.path}.part`)).toBe(false);
    expect(await storage.exists("payload.exe")).toBe(false);
  });

  it("retains failed/oversized jobs while history continues, then retries", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    const config = { ...loadAccountArchiveConfig({}), maxFileBytes: 10 };
    source.records = [attachment(1), attachment(2, 1000), message(3)];
    source.media.mockImplementationOnce(async function* () { yield Buffer.from("abc"); throw new Error("network unavailable"); });
    const service = await runner(source, storage, () => true, config); await service.runCycle();
    const jobs = (await service.store!.jobs(-1001, "", 100)).jobs;
    expect(jobs.map(j => [j.messageId, j.status, j.reason])).toEqual([
      [1, "deferred", "ARCHIVE_SOURCE_OR_IO_ERROR"], [2, "deferred", "file-limit"],
    ]);
    expect(await service.store!.read(`${service.store!.group(-1001)}/checkpoint.json`, {})).toMatchObject({ historyComplete: true });
    const retry = { ...jobs[0]!, retryAt: 0 };
    await service.store!.write(`${service.store!.group(-1001)}/media-jobs/${retry.id}.json`, retry);
    await service.runCycle();
    expect((await service.store!.jobs(-1001, "", 100)).jobs[0]).toMatchObject({ status: "saved", attempts: 2 });
    const mediaFiles = await fs.readdir(await storage.resolveSafePath(`${service.store!.group(-1001)}/media`));
    expect(mediaFiles.every(n => n.endsWith(".bin"))).toBe(true);
  });

  it("does not download protected media and preserves its coverage reason", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    const protectedMessage = attachment(1); protectedMessage.media!.protected = true;
    source.records = [protectedMessage];
    const service = await runner(source, storage); await service.runCycle();
    expect(source.media).not.toHaveBeenCalled();
    expect((await service.store!.jobs(-1001, "", 100)).jobs[0]).toMatchObject({ status: "unavailable", reason: "protected-content" });
  });

  it("counts bytes on failed streams, enforces caps and never marks partial files saved", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    const item = attachment(1); delete item.media!.sizeBytes;
    source.records = [item];
    const service = await runner(source, storage, () => true, { ...loadAccountArchiveConfig({}), maxFileBytes: 4, mediaBytesPerCycle: 4 });
    await service.runCycle();
    const job = (await service.store!.jobs(-1001, "", 100)).jobs[0]!;
    expect(job).toMatchObject({ status: "deferred", reason: "ARCHIVE_MEDIA_BUDGET" });
    expect(job.path).toBeUndefined();
    expect(await fs.readdir(await storage.resolveSafePath(`${service.store!.group(-1001)}/media`))).toEqual([]);
    expect(await service.store!.read(`${service.store!.root}/status.json`, {})).toMatchObject({ mediaBytesThisCycle: 6 });
  });

  it("stops a download if policy changes mid-stream", async () => {
    const storage = await sandbox(); const source = new FakeSource(); let allowed = true;
    source.records = [attachment(1)];
    source.media.mockImplementationOnce(async function* () { yield Buffer.from("abc"); allowed = false; yield Buffer.from("def"); });
    const service = await runner(source, storage, () => allowed); await service.runCycle();
    expect((await service.store!.jobs(-1001, "", 100)).jobs[0]).toMatchObject({ status: "pending" });
    expect(await fs.readdir(await storage.resolveSafePath(`${service.store!.group(-1001)}/media`))).toEqual([]);
  });

  it("checks disk reserve before discovery and leaves recovery state intact", async () => {
    const storage = await sandbox(); const source = new FakeSource();
    const service = await runner(source, storage);
    vi.spyOn(service.store!, "ensureSpace").mockRejectedValueOnce(new Error("ARCHIVE_DISK_RESERVE"));
    await service.runCycle();
    expect(source.groups).not.toHaveBeenCalled();
    expect(await service.store!.read(`${service.store!.root}/status.json`, {})).toMatchObject({ lastError: "ARCHIVE_DISK_RESERVE" });
  });
});
