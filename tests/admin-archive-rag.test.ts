import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AccountArchiveStore } from "../src/storage/account-archive-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { ArchiveRagIndex } from "../src/admin/archive-rag.js";
import { ArchiveExtraction } from "../src/admin/archive-extraction.js";
import { ConsoleData } from "../src/admin/console-data.js";
import type { ActionRequestRecord } from "../src/admin/action-worker.js";

const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); });
const req: ActionRequestRecord = { id: "index-1", group: "91:-1001", account: "91", chatId: -1001,
  action: "index_rag", label: "Index", startedAt: "2026-12-15" };
const quote = "Checkpoint đồng bộ dữ liệu được lưu sau khi xác nhận nguồn.";
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "archive-rag-"));
  cleanup.push(async () => { if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("archive-rag-")) throw new Error("Invalid fixture"); await fs.rm(root, { recursive: true, force: true }); });
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const store = new AccountArchiveStore(sandbox, "91", 0);
  await store.write(`${store.group(-1001)}/group.json`, { chatId: -1001, title: "Fixture", protected: false });
  const save = (id: number, text = quote, date = "2026-12-15") => store.saveMessage({ chatId: -1001, messageId: id,
    text, date, senderId: "7", outgoing: false, raw: {} });
  await save(10);
  const index = new ArchiveRagIndex(sandbox, () => true);
  return { root, sandbox, store, save, index };
}

describe("owner archive retrieval", () => {
  it("indexes archive-only groups, returns citations and replays without duplicates", async () => {
    const { sandbox, index } = await fixture();
    const outcome = await index.execute(req);
    expect(outcome).toMatchObject({ status: "completed", detail: expect.stringContaining("1 nguồn mới") });
    expect(await index.execute(req)).toEqual(outcome);
    expect(await index.execute({ ...req, id: "reindex" })).toMatchObject({ detail: expect.stringContaining("1 không đổi") });
    expect(await index.search(-1001, "91", "đồng bộ")).toMatchObject({ available: true, hits: [{ type: "archive_message", sources: [{ id: 10 }] }] });
    expect(await sandbox.exists(".bot/groups/m1001/memory.sqlite")).toBe(false);
  });
  it("resumes a bounded pass after restart and reports zero eligible sources honestly", async () => {
    const { sandbox, store, save, index } = await fixture();
    for (let id = 11; id < 164; id++) await save(id);
    expect(await index.execute(req)).toMatchObject({ status: "running", trace: expect.arrayContaining([expect.objectContaining({ id: "archive", count: 150 })]) });
    expect(await new ArchiveRagIndex(sandbox, () => true).execute(req)).toMatchObject({ status: "completed" });
    expect(await index.stats(-1001, "91")).toMatchObject({ sources: 154, complete: true });
    await store.write(`${store.group(-1002)}/group.json`, { chatId: -1002, protected: false });
    expect(await index.execute({ ...req, group: "91:-1002", chatId: -1002 })).toMatchObject({ detail: expect.stringContaining("Không có nguồn văn bản đủ điều kiện") });
  }, 60000);
  it("rejects stale, deleted, opted-out, protected and wrong-account evidence", async () => {
    const { sandbox, store, save, index } = await fixture();
    await index.execute(req);
    await save(10, "Nội dung checkpoint đã đổi", "2026-12-16");
    expect((await index.search(-1001, "91", "đồng bộ")).hits).toEqual([]);
    await index.execute({ ...req, id: "edited" });
    expect((await index.search(-1001, "91", "checkpoint")).hits).toHaveLength(1);
    const memory = new GroupMemoryDb(sandbox); cleanup.push(async () => memory.closeAll());
    await memory.setMemberOptOut(-1001, 7, "Fixture", true);
    expect((await index.search(-1001, "91", "checkpoint")).hits).toEqual([]);
    await memory.setMemberOptOut(-1001, 7, "Fixture", false);
    await store.markDeleted(-1001, [10]);
    expect((await index.search(-1001, "91", "checkpoint")).hits).toEqual([]);
    await index.execute({ ...req, id: "deleted" });
    expect(await index.stats(-1001, "91")).toMatchObject({ sources: 0 });
    await expect(index.search(-1001, "92", "checkpoint")).rejects.toThrow("chưa có");
    await expect(new ArchiveRagIndex(sandbox, () => false).execute(req)).rejects.toThrow("phạm vi");
    await store.write(`${store.group(-1001)}/group.json`, { chatId: -1001, protected: true });
    await expect(index.search(-1001, "91", "checkpoint")).rejects.toThrow("bảo vệ");
  });
  it("does not index protected text, redacts credentials and excludes changed sources during indexing", async () => {
    const { sandbox, store, save, index } = await fixture();
    await save(11, "Checkpoint password=example-secret-value dữ liệu đồng bộ");
    await store.saveMessage({ chatId: -1001, messageId: 12, text: quote, date: "2026-12-15", outgoing: false, raw: { noforwards: true } });
    const original = ArchiveExtraction.prototype.eligible;
    let calls = 0;
    const spy = vi.spyOn(ArchiveExtraction.prototype, "eligible").mockImplementation(async function (...args) {
      const row = await original.apply(this, args);
      if (args[1] === 10 && ++calls === 1) await save(10, "A revised source", "2026-12-16");
      return row;
    });
    try { await index.execute(req); } finally { spy.mockRestore(); }
    const results = await index.search(-1001, "91", "checkpoint");
    expect(results.hits.map(h => h.sources[0]?.id)).toEqual([11]);
    expect(JSON.stringify(results)).not.toContain("example-secret-value");
    expect(await sandbox.exists(".bot/groups/m1001/memory.sqlite")).toBe(false);
  });
  it("joins validated extraction evidence and archive text in the console without a bot database", async () => {
    const { sandbox, index } = await fixture();
    const extraction = new ArchiveExtraction(sandbox, () => true, { generate: vi.fn().mockResolvedValue({ text: JSON.stringify({ items: [{
      topic: "Checkpoint", text: quote, confidence: .9, evidence: [{ id: 10, quote }],
    }] }) }) });
    await extraction.execute({ ...req, id: "extract", action: "extract_domains" });
    await index.execute(req);
    const data = new ConsoleData(sandbox, {});
    const result = await data.retrieval(req.group, "checkpoint");
    expect(result).toMatchObject({ available: true, mode: "lexical", hits: expect.arrayContaining([
      expect.objectContaining({ type: "archive_message" }), expect.objectContaining({ type: "archive_extraction" }),
    ]), trace: expect.arrayContaining([expect.objectContaining({ id: "archive", status: "done" }), expect.objectContaining({ id: "vector", status: "skipped" })]) });
    expect(result.contextPreview).toContain("Tin #10");
    expect(await data.overview()).toMatchObject({ groups: [{ archiveRag: { sources: 1 } }] });
  });
  it("keeps account indexes isolated even when group and message IDs match", async () => {
    const { sandbox, index } = await fixture();
    const other = new AccountArchiveStore(sandbox, "92", 0);
    await other.write(`${other.group(-1001)}/group.json`, { chatId: -1001, title: "Other", protected: false });
    await other.saveMessage({ chatId: -1001, messageId: 10, text: "Independent archive source", date: "2026-12-15", outgoing: false, raw: {} });
    await index.execute(req);
    expect((await index.search(-1001, "92", "checkpoint")).hits).toEqual([]);
    await index.execute({ ...req, id: "other", group: "92:-1001", account: "92" });
    expect((await index.search(-1001, "91", "independent")).hits).toEqual([]);
    expect((await index.search(-1001, "92", "independent")).hits).toMatchObject([{ sourceRef: expect.stringContaining("Tài khoản 92") }]);
    await expect(index.search(-1001, "../91", "checkpoint")).rejects.toThrow("tài khoản");
  });
  it("matches Vietnamese words rather than unrelated substrings", async () => {
    const { save, index } = await fixture();
    await save(11, "Mail cũng được nhé, xong dưới bảo đi lắp đảo");
    await save(12, "Đã nhận tài liệu triển khai");
    await index.execute(req);
    expect((await index.search(-1001, "91", "dữ liệu")).hits.map(h => h.sources[0]?.id)).toEqual([10]);
  });
});
