import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AccountArchiveStore } from "../src/storage/account-archive-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { ArchiveExtraction } from "../src/admin/archive-extraction.js";
import { ConsoleData } from "../src/admin/console-data.js";
import { MemberAvatarReader } from "../src/admin/member-avatar.js";
import { ArchiveMemberReader } from "../src/admin/archive-members.js";
import { executeAdminAction } from "../src/admin/action-executor.js";
import { readActionLog, startAdminActionWorker, type ActionRequestRecord } from "../src/admin/action-worker.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const f of cleanups.splice(0).reverse()) await f(); });
const quote = "Checkpoint được lưu trước khi tiến mốc đồng bộ dữ liệu.";
const request: ActionRequestRecord = { id: "fixture", group: "91:-1001", account: "91", chatId: -1001,
  action: "extract_domains", label: "Extract", startedAt: "2026-12-15" };
const output = () => ({ items: [{ topic: "Checkpoint đồng bộ", text: quote, confidence: .9, evidence: [{ id: 10, quote }] }] });
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "admin-extract-"));
  cleanups.push(async () => { if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("admin-extract-")) throw new Error("Invalid fixture"); await fs.rm(root, { recursive: true, force: true }); });
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const store = new AccountArchiveStore(sandbox, "91", 0);
  await store.write(`${store.group(-1001)}/group.json`, { chatId: -1001, title: "First", protected: false });
  await store.saveMessage({ chatId: -1001, messageId: 10, text: quote, senderId: "7", date: "2026-12-15", outgoing: false, raw: {} });
  const memory = new GroupMemoryDb(sandbox); cleanups.push(async () => memory.closeAll());
  const record = async (chatId: number, userId: number, speaker: string) => memory.recordInteraction({ chatId, userId, speaker,
    kind: "qa", question: "checkpoint archive", answer: "Persist checkpoints" });
  await record(-1001, 7, "Name A");
  const ai = { generate: vi.fn().mockResolvedValue({ text: JSON.stringify(output()) }) };
  const service = new ArchiveExtraction(sandbox, () => true, ai);
  const data = new ConsoleData(sandbox, { ACCOUNT_ARCHIVE_ENABLED: "true" });
  return { root, sandbox, store, memory, record, ai, service, data };
}

describe("archive extraction with real isolated persistence", () => {
  it("bounds model input and continues older messages on the next invocation", async () => {
    const { service, store, ai } = await fixture();
    for (let id = 11; id <= 54; id++) await store.saveMessage({ chatId: -1001, messageId: id, text: `${quote} ${id}`,
      senderId: "7", date: "2026-12-15", outgoing: false, raw: {} });
    ai.generate.mockResolvedValue({ text: '{"items":[]}' });
    expect(await service.execute(request)).toMatchObject({ trace: expect.arrayContaining([{ id: "read", status: "done", count: 40,
      detail: "40 văn bản đủ điều kiện; 0 đã xử lý, bị loại hoặc ngoài giới hạn." }]), detail: expect.stringContaining("Còn lịch sử") });
    expect(await service.execute({ ...request, id: "older" })).toMatchObject({ trace: expect.arrayContaining([{ id: "read", status: "done", count: 5,
      detail: "5 văn bản đủ điều kiện; 0 đã xử lý, bị loại hoặc ngoài giới hạn." }]), detail: expect.stringContaining("Đã hết") });
    const prompts = ai.generate.mock.calls.map(c => String(c[0]));
    expect(prompts[0]).toContain('"id":54'); expect(prompts[0]).not.toContain('"id":10');
    expect(prompts[1]).toContain('"id":10');
  });
  it("dispatches through the durable worker, keeps evidence and leaves bot RAG unchanged", async () => {
    const { sandbox, service, data, memory, ai } = await fixture();
    const before = memory.getRagStats(-1001);
    const worker = startAdminActionWorker({ sandbox, onAction: (req, previous) => executeAdminAction(req, previous,
      { allowed: () => true, pull: vi.fn(), index: vi.fn(), analyze: vi.fn(), extract: r => service.execute(r) }) }, 100000);
    await worker.runOnce();
    await data.triggerAction(request.group, "extract_domains"); await worker.runOnce(); await worker.stop();
    expect((await data.actionStatus(request.group)).jobs[0]).toMatchObject({ status: "completed", trace: [
      { id: "read", count: 1 }, { id: "model", count: 1 }, { id: "validate", count: 1 }, { id: "save", count: 1 },
    ] });
    const result = await data.extracted(request.group, "Checkpoint");
    expect(result.items).toMatchObject([{ text: quote, evidence: [{ id: 10, quote }], sources: [{ id: 10, senderId: "7" }] }]);
    expect(memory.getRagStats(-1001)).toEqual(before);
    expect(ai.generate.mock.calls[0]?.[1]).toMatchObject({ context: { allowedActions: [], phase: "assessment" } });
  });
  it("replays a completed request without inference and skips processed revisions", async () => {
    const { service, ai } = await fixture();
    const result = await service.execute(request);
    expect(await service.execute(request)).toEqual(result);
    expect(await service.execute({ ...request, id: "second" })).toMatchObject({ trace: [
      { id: "read", count: 1 }, { id: "model", status: "skipped", count: 0 }, { id: "validate", count: 0 }, { id: "save", count: 0 },
    ] });
    expect(ai.generate).toHaveBeenCalledTimes(1);
  });
  it("rejects invented sources, wrong quotes and low confidence without storing false knowledge", async () => {
    const { service, ai } = await fixture(); const valid = output().items[0]!;
    ai.generate.mockResolvedValue({ text: JSON.stringify({ items: [
      { ...valid, evidence: [{ id: 999, quote }] }, { ...valid, evidence: [{ id: 10, quote: "A fabricated quote that never existed" }] },
      { ...valid, confidence: .2 },
    ] }) });
    expect(await service.execute(request)).toMatchObject({ trace: [{ id: "read" }, { id: "model", count: 3 }, { id: "validate", count: 0 }, { id: "save", count: 0 }] });
    expect((await service.list(-1001, "91")).items).toEqual([]);
  });
  it("does not advance on invalid model output and can retry", async () => {
    const { service, ai, sandbox } = await fixture();
    ai.generate.mockResolvedValueOnce({ text: "not JSON" });
    await expect(service.execute(request)).rejects.toThrow("sai cấu trúc");
    expect(await sandbox.exists(".bot/maintenance/extractions/91/m1001/cursor.json")).toBe(false);
    expect(await service.execute(request)).toMatchObject({ status: "completed" });
    expect(ai.generate).toHaveBeenCalledTimes(2);
  });
  it("hides changed/deleted sources and respects opt-out before model invocation", async () => {
    const { service, store, memory, ai } = await fixture();
    await service.execute(request);
    await memory.setMemberOptOut(-1001, 7, "Name", true);
    expect((await service.list(-1001, "91")).items).toEqual([]);
    await service.execute({ ...request, id: "opt-out" }); expect(ai.generate).toHaveBeenCalledTimes(1);
    await memory.setMemberOptOut(-1001, 7, "Name", false);
    await store.markDeleted(-1001, [10]);
    expect((await service.list(-1001, "91")).items).toEqual([]);
  });
  it("rechecks source revision after inference and refuses protected/disabled scopes", async () => {
    const { service, ai, store, sandbox } = await fixture();
    ai.generate.mockImplementationOnce(async () => {
      await store.saveMessage({ chatId: -1001, messageId: 10, text: "Edited text", date: "2026-12-16", outgoing: false, raw: {} });
      return { text: JSON.stringify(output()) };
    });
    await expect(service.execute(request)).rejects.toThrow("nguồn hoặc quyền");
    await expect(new ArchiveExtraction(sandbox, () => false, ai).execute(request)).rejects.toThrow("phạm vi");
    await store.write(`${store.group(-1001)}/group.json`, { chatId: -1001, protected: true });
    await expect(service.execute(request)).rejects.toThrow("bảo vệ");
  });
});

describe("member identity tree and bulk scheduling", () => {
  it("joins actual archive senders across groups and permits archive-only navigation without invented profiles", async () => {
    const { data, store, sandbox } = await fixture();
    for (const chatId of [-1002, -1003]) {
      await store.write(`${store.group(chatId)}/group.json`, { chatId, title: `Archive ${chatId}`, protected: false });
      await store.saveMessage({ chatId, messageId: 1, senderId: "7", text: "Actual sender", date: "2026-12-15T01:00:00Z", outgoing: false, raw: {} });
    }
    await store.saveMessage({ chatId: -1003, messageId: 2, senderId: "7", text: "Second", date: "2026-12-15T02:00:00Z", outgoing: false, raw: {} });
    const tree = await data.memberTree(request.group, 7);
    expect(tree.branches.map(b=>b.chatId)).toEqual([-1001, -1002, -1003]);
    expect(tree.branches[2]).toMatchObject({ key: "91:-1003", archive: { count: 2, firstAt: "2026-12-15T01:00:00Z", lastAt: "2026-12-15T02:00:00Z" },
      accountOwner: false, interactions: 0, profile: null, membership: "unknown" });
    expect((await data.members("91:-1003")).items).toMatchObject([{ userId: 7, archive: { count: 2 }, profile: null }, { userId: 91 }]);
    expect((await data.memberTree("91:-1003", 7)).branches).toHaveLength(3);
    expect(await sandbox.exists(".bot/groups/m1003/memory.sqlite")).toBe(false);
  });
  it("does not infer membership from mentions, forwards, other senders or deleted/protected/opted-out sources", async () => {
    const { data, store, memory, sandbox } = await fixture();
    for (const chatId of [-1002, -1003, -1004, -1005, -1006]) {
      await store.write(`${store.group(chatId)}/group.json`, { chatId, title: "Evidence", protected: chatId === -1005 });
      await store.saveMessage({ chatId, messageId: 1, senderId: chatId === -1002 ? "8" : "7", text: "@Name A", date: "2026-12-15", outgoing: false,
        raw: { fwd_from: { from_id: { user_id: 7 } } } });
    }
    await store.markDeleted(-1003, [1]);
    await memory.setMemberOptOut(-1004, 7, "Name A", true);
    const scoped = new ConsoleData(sandbox, { DISABLED_GROUP_IDS: "-1006" });
    expect((await scoped.memberTree(request.group, 7)).branches.map(b=>b.chatId)).toEqual([-1001]);
    await expect(data.memberTree("91:-1002", 7)).rejects.toMatchObject({ status: 404 });
    expect((await data.members("91:-1004")).items.some(m=>Number(m.userId)===7)).toBe(false);
  });
  it("revalidates cached avatar source proof and reports bounded scans", async () => {
    const { store, sandbox } = await fixture();
    await store.write(`${store.group(-1002)}/group.json`, { chatId: -1002, title: "Sender group", protected: false });
    for (let id=1;id<=3;id++) await store.saveMessage({ chatId: -1002, messageId: id, senderId: String(id+6), text: "Source", date: "2026-12-15", outgoing: false, raw: {} });
    const reader = new MemberAvatarReader("");
    const fetchAvatar = vi.spyOn(reader, "read").mockResolvedValue({ body: Buffer.from([255,216,255]), mime: "image/jpeg" });
    const data = new ConsoleData(sandbox, {}, reader);
    await data.members("91:-1002"); await data.avatar("91:-1002", 7);
    await store.markDeleted(-1002, [1]);
    await expect(data.avatar("91:-1002", 7)).rejects.toMatchObject({ status: 404 });
    expect(fetchAvatar).toHaveBeenCalledTimes(1);
    const scanned = await new ArchiveMemberReader(sandbox).scan({ account: "91", chatId: -1002, base: store.group(-1002) }, { remaining: 1 });
    expect({ scanned: scanned.scanned, limited: scanned.limited, ids: [...scanned.members.keys()] }).toEqual({ scanned: 1, limited: true, ids: [9] });
  });
  it("includes every owner archive, merges bot evidence and supports navigation without a bot database", async () => {
    const { data, store, record, sandbox } = await fixture();
    await record(-1001, 91, "owner-name");
    await record(-1002, 91, "renamed-owner");
    await store.write(`${store.group(-1002)}/group.json`, { chatId: -1002, title: "Second", protected: false });
    await store.write(`${store.group(-1003)}/group.json`, { chatId: -1003, title: "Silent group", protected: false });
    const foreign = new AccountArchiveStore(sandbox, "92", 0);
    await foreign.write(`${foreign.group(-1004)}/group.json`, { chatId: -1004, title: "Other account", protected: false });
    const tree = await data.memberTree(request.group, 91);
    expect(tree.branches.map(b => b.chatId).sort()).toEqual([-1001, -1002, -1003].sort());
    expect(tree.branches.find(b => b.chatId === -1002)).toMatchObject({ key: "91:-1002", interactions: 1,
      accountOwner: true, membership: "unknown" });
    expect(tree.branches.find(b => b.chatId === -1003)).toMatchObject({ key: "91:-1003", interactions: 0,
      profile: null, analyzed: 0, accountOwner: true, membership: "unknown" });
    expect((await data.members("91:-1003")).items).toMatchObject([{ userId: 91, profile: null, totalAnalyzed: 0, accountOwner: true }]);
    expect((await data.memberTree("91:-1003", 91)).branches).toHaveLength(3);
    expect(await sandbox.exists(".bot/groups/m1003/memory.sqlite")).toBe(false);
    expect((await data.memberTree(request.group, 7)).branches.map(b => b.chatId)).toEqual([-1001]);
    await expect(data.memberTree("91:-1003", 92)).rejects.toMatchObject({ status: 404 });
  });
  it("does not bypass opt-out, disabled or allowlist policies for archive owners", async () => {
    const { data, store, memory, sandbox } = await fixture();
    for (const chatId of [-1002, -1003]) await store.write(`${store.group(chatId)}/group.json`, { chatId, title: "Owner group", protected: false });
    await memory.setMemberOptOut(-1002, 91, "Owner", true);
    expect((await data.memberTree(request.group, 91)).branches.map(b => b.chatId).sort()).toEqual([-1001, -1003].sort());
    expect((await data.members("91:-1002")).items).toEqual([]);
    await expect(data.memberTree("91:-1002", 91)).rejects.toMatchObject({ status: 404 });
    await expect(data.avatar("91:-1002", 91)).rejects.toMatchObject({ status: 404 });
    const scoped = new ConsoleData(sandbox, { ALLOWED_GROUP_IDS: "-1001,-1002", DISABLED_GROUP_IDS: "-1002" });
    expect((await scoped.memberTree(request.group, 91)).branches.map(b => b.chatId)).toEqual([-1001]);
  });
  it("allows the scoped owner avatar without a bot database and denies unrelated IDs before fetching", async () => {
    const { store, sandbox, memory } = await fixture();
    await store.write(`${store.group(-1002)}/group.json`, { chatId: -1002, title: "Silent group", protected: false });
    const reader = new MemberAvatarReader("");
    const image = { body: Buffer.from([255, 216, 255]), mime: "image/jpeg" };
    const fetchAvatar = vi.spyOn(reader, "read").mockResolvedValue(image);
    const data = new ConsoleData(sandbox, {}, reader);
    expect(await data.avatar("91:-1002", 91)).toEqual(image);
    await expect(data.avatar("91:-1002", 92)).rejects.toMatchObject({ status: 404 });
    await memory.setMemberOptOut(-1002, 91, "Owner", true);
    await expect(data.avatar("91:-1002", 91)).rejects.toMatchObject({ status: 404 });
    expect(fetchAvatar.mock.calls).toEqual([[91, { account: "91", chatId: -1002 }]]);
  });
  it("includes owner archives beyond the old 64-group limit and ignores mismatched metadata", async () => {
    const { store, data } = await fixture();
    for (let chatId = -1002; chatId >= -1066; chatId--) {
      await store.write(`${store.group(chatId)}/group.json`, { chatId, title: `Group ${chatId}`, protected: false });
    }
    await store.write(`${store.group(-1067)}/group.json`, { chatId: -9999, title: "Mismatched", protected: false });
    const tree = await data.memberTree(request.group, 91);
    expect({ branches: tree.branches.length, unique: new Set(tree.branches.map(b => b.chatId)).size,
      unreadable: tree.unreadable, limited: tree.limited }).toEqual({ branches: 66, unique: 66, unreadable: 0, limited: false });
  });
  it("paginates a synthetic owner with bot members without omissions or duplicates", async () => {
    const { data, record } = await fixture();
    for (let id = 50; id <= 105; id++) if (id !== 91) await record(-1001, id, "Member");
    const first = await data.members(request.group);
    const second = await data.members(request.group, first.next!);
    const ids = [...first.items, ...second.items].map(m => Number(m.userId));
    expect(ids).toEqual([7, ...Array.from({ length: 56 }, (_, i) => i + 50)]);
    expect(second.next).toBeNull();
  });
  it("joins exact IDs across renamed members, never same names, and excludes policy/opt-out branches", async () => {
    const { data, record, memory, sandbox } = await fixture();
    await record(-1002, 7, "Name B"); await record(-1003, 8, "Name A");
    await record(-1004, 7, "Name C"); await memory.setMemberOptOut(-1004, 7, "Name C", true);
    expect((await data.memberTree(request.group, 7)).branches.map(b => [b.chatId, b.displayName])).toEqual([[-1001, "Name A"], [-1002, "Name B"]]);
    const blocked = new ConsoleData(sandbox, { DISABLED_GROUP_IDS: "-1002" });
    expect((await blocked.memberTree(request.group, 7)).branches.map(b => b.chatId)).toEqual([-1001]);
    await expect(data.memberTree(request.group, 8)).rejects.toMatchObject({ status: 404 });
    await memory.setMemberOptOut(-1001, 7, "Name A", true);
    await expect(data.memberTree(request.group, 7)).rejects.toMatchObject({ status: 404 });
  });
  it("queues all permitted groups once, skips absent archives and reports missing capability", async () => {
    const { sandbox, data, store, record } = await fixture();
    await store.write(`${store.group(-1002)}/group.json`, { chatId: -1002, title: "Second", protected: false });
    await record(-1003, 9, "Bot-only");
    await sandbox.makeDir(".bot/maintenance");
    await fs.writeFile(await sandbox.resolveSafePath(".bot/maintenance/action-worker.json"), JSON.stringify({ version: 2,
      at: new Date().toISOString(), stopped: false, supportedActions: ["extract_domains"] }));
    const [a, b] = await Promise.all([data.triggerBulk("extract_domains"), data.triggerBulk("extract_domains")]);
    expect(a.results.map(r => r.status).sort()).toEqual(["queued", "queued", "skipped"]);
    expect(b.results.map(r => r.status).sort()).toEqual(["queued", "queued", "skipped"]);
    expect(await readActionLog(sandbox, "requests")).toHaveLength(2);
    expect((await data.bulkStatus()).groups.flatMap(g => g.jobs)).toHaveLength(2);
    const scoped = new ConsoleData(sandbox, { ALLOWED_GROUP_IDS: "-1001" });
    expect((await scoped.triggerBulk("extract_domains")).results).toHaveLength(1);
    await fs.writeFile(await sandbox.resolveSafePath(".bot/maintenance/action-worker.json"), JSON.stringify({ version: 2, at: new Date().toISOString() }));
    expect((await data.triggerBulk("extract_domains")).results.filter(r => r.status === "failed")).toHaveLength(2);
  });
});
