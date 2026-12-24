import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startAdminActionWorker, readActionLog, type ActionResultRecord, type ActionRequestRecord } from "../src/admin/action-worker.js";
import { executeAdminAction, type AdminActionServices } from "../src/admin/action-executor.js";
import { ConsoleData } from "../src/admin/console-data.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { ArchiveDeferredError, type ArchivePullPass } from "../src/storage/account-archive-service.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const f of cleanups.splice(0).reverse()) await f(); });
async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "admin-worker-"));
  cleanups.push(async () => {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("admin-worker-")) throw new Error("Invalid fixture");
    await fs.rm(root, { recursive: true, force: true });
  });
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  await sandbox.makeDir(".bot/maintenance"); await sandbox.makeDir(".bot/groups/m1001");
  const write = async (name: string, data: unknown) => fs.writeFile(await sandbox.resolveSafePath(`.bot/${name}`), JSON.stringify(data));
  await write("heartbeat.json", { updatedAt: new Date().toISOString(), mtprotoOk: true });
  await write("maintenance/action-worker.json", { version: 2, at: new Date().toISOString(), stopped: false });
  const data = new ConsoleData(sandbox, { ACCOUNT_ARCHIVE_ENABLED: "true" });
  return { sandbox, data, write };
}
const request: ActionRequestRecord = { id: "test", group: "bot:-1001", chatId: -1001, account: "bot", action: "pull_all", label: "Pull", startedAt: "2026-12-15" };
const pass: ArchivePullPass = { historyComplete: true, messagesProcessed: 2, mediaSaved: 1, mediaPending: 0, mediaUnavailable: 0, scanStart: "", scanEnd: "", retryAt: 0 };
const services = (): AdminActionServices => ({ allowed: () => true, pull: vi.fn().mockResolvedValue(pass),
  index: vi.fn().mockResolvedValue({ groupsScanned: 1, itemsEmbedded: 4 }), analyze: vi.fn().mockResolvedValue([{ status: "updated", distilledCount: 2 }]) });

describe("real admin execution", () => {
  it("reports collector contention separately from a Telegram rate limit", async () => {
    const deps=services();const retryAt=Date.now()+15000;
    deps.pull=vi.fn().mockRejectedValue(new ArchiveDeferredError(retryAt,"collector_busy"));
    const result=await executeAdminAction(request,undefined,deps);
    expect(result).toEqual({status:"running",retryAt,
      detail:"Bộ thu thập đang xử lý một lượt khác; worker tiếp tục việc khác và tự thử lại sau. Checkpoint được giữ nguyên."});
  });
  it("keeps a throttled pull running and retains prior progress", async () => {
    const deps = services();
    const retryAt = Date.now() + 60000;
    const progress = { sweepStarted: true, mediaPending: true, messagesProcessed: 40, mediaSaved: 2 };
    deps.pull = vi.fn().mockRejectedValue(new ArchiveDeferredError(retryAt));
    const result = await executeAdminAction(request, { version: 2, id: request.id, status: "running",
      detail: "More pages", updatedAt: "now", progress }, deps);
    expect(result).toEqual({ status: "running", retryAt, progress,
      detail: "Telegram yêu cầu chờ; tác vụ sẽ tự tiếp tục sau thời gian thử lại." });
  });
  it("calls collection and does not complete a partial media sweep", async () => {
    const deps = services();
    deps.pull = vi.fn().mockResolvedValue({ ...pass, scanStart: "middle", scanEnd: "" });
    expect(await executeAdminAction(request, undefined, deps)).toMatchObject({ status: "running" });
    expect(deps.pull).toHaveBeenCalledWith(-1001, "bot");
    deps.pull = vi.fn().mockResolvedValue(pass);
    expect(await executeAdminAction(request, undefined, deps)).toMatchObject({ status: "completed", progress: { mediaSaved: 1, messagesProcessed: 2 } });
  });
  it("retains pending-media evidence across chunks until a full clean sweep", async () => {
    const deps = services(); deps.pull = vi.fn().mockResolvedValue({ ...pass, scanEnd: "cursor", mediaPending: 1 });
    const first = await executeAdminAction(request, undefined, deps);
    deps.pull = vi.fn().mockResolvedValue({ ...pass, scanStart: "cursor" });
    const second = await executeAdminAction(request, { ...first, version: 2, id: "test", updatedAt: "now" }, deps);
    expect([first.status, second.status]).toEqual(["running", "running"]);
    deps.pull = vi.fn().mockResolvedValue(pass);
    expect(await executeAdminAction(request, { ...second, version: 2, id: "test", updatedAt: "now" }, deps)).toMatchObject({ status: "completed" });
  });
  it("fails closed for disabled groups, disconnected collection and unsupported actions", async () => {
    const deps = services(); deps.allowed = () => false;
    await expect(executeAdminAction(request, undefined, deps)).rejects.toThrow("Nhóm bị tắt");
    expect(deps.pull).not.toHaveBeenCalled();
    deps.allowed = () => true; deps.pull = vi.fn().mockRejectedValue(new Error("MTProto chưa kết nối"));
    await expect(executeAdminAction(request, undefined, deps)).rejects.toThrow("MTProto");
    await expect(executeAdminAction({ ...request, action: "extract_domains" }, undefined, deps)).rejects.toThrow("chưa có bộ thực thi");
  });
  it("indexes and analyzes only the selected group and reports model failures", async () => {
    const deps = services();
    expect(await executeAdminAction({ ...request, action: "index_rag" }, undefined, deps)).toMatchObject({ status: "completed", detail: expect.stringContaining("4 embedding") });
    expect(deps.index).toHaveBeenCalledExactlyOnceWith(-1001);
    expect(await executeAdminAction({ ...request, action: "analyze_members" }, undefined, deps)).toMatchObject({ status: "completed", detail: expect.stringContaining("1 hồ sơ") });
    expect(deps.analyze).toHaveBeenCalledExactlyOnceWith(-1001);
    deps.index = vi.fn().mockResolvedValue({ groupsScanned: 0, itemsEmbedded: 0 });
    await expect(executeAdminAction({ ...request, action: "index_rag" }, undefined, deps)).rejects.toThrow("Model embedding");
  });
  it("dispatches archive indexing to its scoped resumable service", async () => {
    const deps = services(), outcome = { status: "running" as const, detail: "150 nguồn đã xét" };
    const indexArchive = vi.fn().mockResolvedValue(outcome);
    const req = { ...request, action: "index_rag" as const, account: "91", group: "91:-1001" };
    expect(await executeAdminAction(req, undefined, { ...deps, indexArchive })).toEqual(outcome);
    expect(indexArchive).toHaveBeenCalledExactlyOnceWith(req);
    expect(deps.index).not.toHaveBeenCalled();
  });
});

describe("durable console queue", () => {
  it("alternates bulk analysis and pull passes across a worker restart without dropping requests", async () => {
    const {sandbox}=await setup();
    const requests=["p1","p2","a1","a2","a3"].map(id=>({...request,id,action:id.startsWith("p")?"pull_all":"extract_domains"}));
    await fs.writeFile(await sandbox.resolveSafePath(".bot/maintenance/action-requests.jsonl"),requests.map(r=>JSON.stringify(r)+"\n").join(""));
    const onAction=vi.fn().mockImplementation(async (req:ActionRequestRecord)=>({status:req.action==="pull_all"?"running":"completed",detail:"Pass recorded"}));
    const first=startAdminActionWorker({sandbox,onAction},100000);
    await first.runOnce();await first.runOnce();await first.stop();
    const resumed=startAdminActionWorker({sandbox,onAction},100000);
    await resumed.runOnce();await resumed.runOnce();await resumed.runOnce();await resumed.stop();
    expect(onAction.mock.calls.map(([req])=>req.id)).toEqual(["a1","p1","a2","p2","a3"]);
    expect((await readActionLog(sandbox,"requests")).length).toBe(5);
  });
  it("rechecks the queue between passes so interactive work is not trapped behind a bulk pull", async () => {
    const {sandbox,data}=await setup();
    await sandbox.makeDir(".bot/groups/m1002");
    await data.triggerAction("bot:-1001","pull_all");await data.triggerAction("bot:-1002","pull_all");
    const onAction=vi.fn().mockResolvedValue({status:"running",detail:"More pages"});
    const worker=startAdminActionWorker({sandbox,onAction},100000);await worker.runOnce();
    expect(onAction).toHaveBeenCalledTimes(1);
    await data.triggerAction("bot:-1001","index_rag");
    onAction.mockResolvedValueOnce({status:"completed",detail:"Indexed"});await worker.runOnce();
    expect(onAction.mock.calls[1]?.[0]).toMatchObject({action:"index_rag"});
    await worker.runOnce();await worker.stop();
    expect(onAction.mock.calls[2]?.[0]).toMatchObject({chatId:-1002,action:"pull_all"});
  });
  it("resumes an interrupted pull after a graceful worker restart", async () => {
    const { sandbox, data } = await setup();
    await data.triggerAction(request.group, "pull_all");
    let entered!: () => void, interrupt!: (error: Error) => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const work = new Promise<never>((_, reject) => { interrupt = reject; });
    const worker = startAdminActionWorker({ sandbox, onAction: () => { entered(); return work; } }, 100000);
    await started;
    const stopping = worker.stop(); interrupt(new Error("ARCHIVE_INTERRUPTED")); await stopping;
    expect((await data.actionStatus(request.group)).jobs[0]).toMatchObject({ status: "running", phase: "worker_unavailable" });
    const resumed = startAdminActionWorker({ sandbox, onAction: async () => ({ status: "completed", detail: "Resumed" }) }, 100000);
    await resumed.runOnce(); await resumed.stop();
    expect((await data.actionStatus(request.group)).jobs[0]).toMatchObject({ status: "completed", detail: "Resumed" });
  });
  it("separates active execution, waiting passes, retries and old failures without rewriting receipts", async () => {
    const { sandbox, data, write } = await setup();
    const requests = ["old", "next", "later", "active"].map((id, i) => ({ ...request, id,
      action: i === 2 ? "index_rag" : i === 3 ? "analyze_members" : "pull_all" }));
    const retryAt = Date.now() + 60000;
    const results = [
      { id: "old", status: "failed", detail: "ARCHIVE_INTERRUPTED" },
      { id: "next", status: "running", detail: "Partial", progress: { messagesProcessed: 100, mediaSaved: 20, mediaPending: true, sweepStarted: true } },
      { id: "later", status: "running", detail: "Wait", retryAt },
      { id: "active", status: "running", detail: "Working" },
    ].map(r => ({ ...r, version: 2, updatedAt: new Date().toISOString() }));
    await fs.writeFile(await sandbox.resolveSafePath(".bot/maintenance/action-requests.jsonl"), requests.map(r=>JSON.stringify(r)+"\n").join(""));
    const resultPath = await sandbox.resolveSafePath(".bot/maintenance/action-results.jsonl");
    const original = results.map(r=>JSON.stringify(r)+"\n").join("");
    await fs.writeFile(resultPath, original);
    await write("maintenance/action-worker.json", { version: 2, at: new Date().toISOString(), activeJob: "active", stopped: false });
    expect((await data.actionStatus(request.group)).jobs).toMatchObject([
      { id: "active", phase: "active", historical: false }, { id: "later", phase: "retrying", retryAt },
      { id: "next", phase: "waiting", progress: { messagesProcessed: 100, mediaSaved: 20 } },
      { id: "old", phase: "failed", historical: true, detail: "ARCHIVE_INTERRUPTED" },
    ]);
    expect((await data.bulkStatus()).groups[0]).toMatchObject({ jobs: [{ id: "active" }, { id: "later" }, { id: "next" }], history: [{ id: "old" }] });
    await write("maintenance/action-worker.json", { version: 2, at: new Date(Date.now()-31000).toISOString(), activeJob: "active" });
    expect((await data.actionStatus(request.group)).jobs.map(j=>j.phase)).toEqual(["worker_unavailable", "worker_unavailable", "worker_unavailable", "failed"]);
    expect(await fs.readFile(resultPath, "utf8")).toBe(original);
  });
  it("persists queued state, deduplicates simultaneous clicks and survives a console restart", async () => {
    const { sandbox, data } = await setup();
    const jobs = await Promise.all([data.triggerAction("bot:-1001", "pull_all"), data.triggerAction("bot:-1001", "pull_all")]);
    expect(jobs.map(j => j.status)).toEqual(["queued", "queued"]);
    expect(jobs[0]!.id).toBe(jobs[1]!.id);
    const restarted = new ConsoleData(sandbox, { ACCOUNT_ARCHIVE_ENABLED: "true" });
    expect(await restarted.actionStatus("bot:-1001")).toMatchObject({ jobs: [{ id: jobs[0]!.id, status: "queued" }] });
  });
  it("rejects absent workers and disconnected MTProto before enqueueing", async () => {
    const { sandbox, data, write } = await setup();
    await write("heartbeat.json", { updatedAt: new Date().toISOString(), mtprotoOk: false });
    await expect(data.triggerAction("bot:-1001", "pull_all")).rejects.toMatchObject({ status: 503 });
    await write("maintenance/action-worker.json", { version: 1 });
    await expect(data.triggerAction("bot:-1001", "index_rag")).rejects.toMatchObject({ status: 503 });
    expect(await sandbox.exists(".bot/maintenance/action-requests.jsonl")).toBe(false);
  });
  it("records real worker outcomes and does not repeat terminal work after restart", async () => {
    const { sandbox, data } = await setup();
    await data.triggerAction("bot:-1001", "pull_all");
    const onAction = vi.fn().mockResolvedValue({ status: "completed", detail: "Saved" });
    const first = startAdminActionWorker({ sandbox, onAction }, 100000);
    await first.runOnce(); await first.stop();
    expect(await data.actionStatus("bot:-1001")).toMatchObject({ jobs: [{ status: "completed", detail: "Saved" }] });
    const second = startAdminActionWorker({ sandbox, onAction }, 100000);
    await second.runOnce(); await second.stop();
    expect(onAction).toHaveBeenCalledTimes(1);
    expect((await readActionLog<ActionResultRecord>(sandbox, "results")).map(r => r.status)).toEqual(["running", "completed"]);
  });
  it("resumes nonterminal progress and records failure instead of success", async () => {
    const { sandbox, data } = await setup();
    await data.triggerAction("bot:-1001", "pull_all");
    const onAction = vi.fn().mockResolvedValueOnce({ status: "running", detail: "More pages", retryAt: 0 }).mockRejectedValueOnce(new Error("MTProto chưa kết nối"));
    const first = startAdminActionWorker({ sandbox, onAction }, 100000); await first.runOnce(); await first.stop();
    const second = startAdminActionWorker({ sandbox, onAction }, 100000); await second.runOnce(); await second.stop();
    expect(onAction.mock.calls[1]?.[1]).toMatchObject({ status: "running", detail: "More pages" });
    expect(await data.actionStatus("bot:-1001")).toMatchObject({ jobs: [{ status: "failed", detail: "MTProto chưa kết nối" }] });
  });
});
