import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { MediaMemoryStore } from "../src/storage/media-memory.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { handleMediaRetrievalAction } from "../src/telegram/actions/media-retrieval-actions.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "../src/telegram/actions/types.js";
import { discoverTools } from "../src/ai/tool-discovery.js";
import { mergeTurnContext } from "../src/ai/turn-context.js";
import { GroupSyncService } from "../src/storage/group-sync-service.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.restoreAllMocks(); });

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "context-media-"));
  const sandbox = new SandboxFs(dir);
  await sandbox.ensureRoot();
  const memoryDb = new GroupMemoryDb(sandbox);
  const mediaMemory = new MediaMemoryStore(memoryDb);
  const store = new KnowledgeStore(sandbox);
  const audit = new AuditLogger(sandbox);
  cleanups.push(async () => { memoryDb.closeAll(); await fs.rm(dir, { recursive: true, force: true }); });
  const jpeg = await sharp({ create: { width: 120, height: 80, channels: 3, background: "blue" } }).jpeg().toBuffer();
  const publisher = { publishPhoto: vi.fn().mockResolvedValue({}) } as any;
  const downloadMtprotoPhoto = vi.fn().mockResolvedValue(jpeg);
  const deps: ActionHandlerDeps = { sandbox, memoryDb, mediaMemory, store, audit, publisher, downloadMtprotoPhoto };
  const ctx: ActionExecutionContext = { chatId: -1001, userId: 1, role: "member", botId: 2, isGroupChat: true, displayName: "Tester", api: {} as any };
  const state: ActionMutableState = { lines: [], observations: [], isAdmin: false };
  const photo = mediaMemory.recordPhoto(ctx.chatId, { telegramFileId: "fixture", messageId: 7, senderUserId: 1, senderName: "Tester", caption: "diagram", createdAt: "2024-01-02T10:00:00Z" });
  const executor = new ActionExecutor(sandbox, store, publisher, audit, undefined, undefined, undefined, undefined, undefined, memoryDb, undefined, undefined, undefined, undefined, undefined, undefined, undefined, mediaMemory);
  executor.setMtprotoPhotoDownloader(downloadMtprotoPhoto);
  return { deps, ctx, state, photo, jpeg, executor };
}

describe("scoped media retrieval and execution evidence", () => {
  it("returns candidates without publishing or silently choosing an ambiguous result", async () => {
    const { deps, ctx, state } = await fixture();
    deps.mediaMemory!.recordPhoto(ctx.chatId, { telegramFileId: "second", messageId: 8, senderUserId: 1, senderName: "Tester", caption: "diagram" });
    await handleMediaRetrievalAction({ type: "find_media", query: "diagram", limit: 3 }, ctx, deps, state);
    expect(JSON.parse(state.observations[0]!.output).candidates).toHaveLength(2);
    expect(state.observations[0]!.image).toBeUndefined();
    expect(deps.publisher.publishPhoto).not.toHaveBeenCalled();
    expect(deps.downloadMtprotoPhoto).not.toHaveBeenCalled();
  });

  it("reuses a verified old local file and supplies actual pixels", async () => {
    const { deps, ctx, state, photo, jpeg } = await fixture();
    const source = "downloads/m1001/photo/2024-01/2024-01-02_msg7_saved.jpg";
    await deps.sandbox.writeBinaryFile(source, jpeg, 100_000);
    await handleMediaRetrievalAction({ type: "load_media", artifactId: photo.id }, ctx, deps, state);
    expect(state.observations[0]).toMatchObject({ status: "success", image: { relativePath: source, artifactId: photo.id, width: 120, height: 80 } });
    expect((await sharp(Buffer.from(state.observations[0]!.image!.base64, "base64")).metadata()).format).toBe("jpeg");
    expect(deps.downloadMtprotoPhoto).not.toHaveBeenCalled();
  });

  it("rejects a foreign artifact ID before reading or downloading its file", async () => {
    const { deps, ctx, state, photo } = await fixture();
    await expect(handleMediaRetrievalAction({ type: "load_media", artifactId: photo.id }, { ...ctx, chatId: -2002 }, deps, state)).rejects.toThrow("nhóm hiện tại");
    expect(deps.downloadMtprotoPhoto).not.toHaveBeenCalled();
    expect(state.observations).toEqual([]);
  });

  it("materializes a missing source using only the scoped stored message ID", async () => {
    const { deps, ctx, state, photo } = await fixture();
    await handleMediaRetrievalAction({ type: "load_media", artifactId: photo.id }, ctx, deps, state);
    expect(deps.downloadMtprotoPhoto).toHaveBeenCalledWith(ctx.chatId, 7);
    expect(state.observations[0]).toMatchObject({ status: "success", image: { artifactId: photo.id } });
  });

  it("finds matching old photos beyond the recency window", async () => {
    const { deps, ctx, photo } = await fixture();
    for (let i = 0; i < 205; i += 1) deps.mediaMemory!.recordPhoto(ctx.chatId, { telegramFileId: `recent-${i}`, messageId: 100 + i, senderUserId: 1, senderName: "Tester", caption: "unrelated", createdAt: "2025-01-02T10:00:00Z" });
    expect(deps.mediaMemory!.searchPhotos(ctx.chatId, { query: "diagram" }).map((hit) => hit.photo.id)).toEqual([photo.id]);
  });

  it("does not start network or publication work after the turn deadline", async () => {
    const { deps, ctx, photo, executor } = await fixture();
    const result = await executor.executeAll([{ type: "load_media", artifactId: photo.id }], { ...ctx, allowedActions: ["load_media"], deadlineMs: Date.now() - 1 });
    expect(result.results).toEqual([{ tool: "load_media", status: "denied" }]);
    expect(deps.downloadMtprotoPhoto).not.toHaveBeenCalled();
    expect(deps.publisher.publishPhoto).not.toHaveBeenCalled();
  });

  it("reports failure and denies identical retries without claiming success", async () => {
    const { deps, ctx, photo, executor } = await fixture();
    vi.mocked(deps.downloadMtprotoPhoto!).mockResolvedValue(null);
    const action = { type: "load_media" as const, artifactId: photo.id };
    const scope = { ...ctx, allowedActions: ["load_media" as const], attemptedActionKeys: new Set<string>() };
    const first = await executor.executeAll([action], scope);
    const second = await executor.executeAll([action], scope);
    expect(first.results).toEqual([{ tool: "load_media", status: "failed" }]);
    expect(second.results).toEqual([{ tool: "load_media", status: "denied" }]);
    expect(deps.downloadMtprotoPhoto).toHaveBeenCalledTimes(1);
    expect(deps.publisher.publishPhoto).not.toHaveBeenCalled();
  });

  it("does not annotate unseen pixels or report a failed publication as success", async () => {
    const { deps, ctx, jpeg, executor } = await fixture();
    const source = "uploads/current.jpg";
    await deps.sandbox.writeBinaryFile(source, jpeg, 100_000);
    const action = { type: "annotate_image" as const, source, annotations: [{ shape: "circle" as const, xPct: 50, yPct: 50, wPct: 30, hPct: 30, label: "target", color: "red" as const }] };
    const first = await executor.executeAll([action], { ...ctx, allowedActions: ["annotate_image"] });
    expect(first.results).toEqual([{ tool: "annotate_image", status: "failed" }]);
    expect(deps.publisher.publishPhoto).not.toHaveBeenCalled();
    vi.mocked(deps.publisher.publishPhoto).mockRejectedValueOnce(new Error("Telegram unavailable"));
    const second = await executor.executeAll([action], { ...ctx, allowedActions: ["annotate_image"], viewedImagePaths: [source] });
    expect(second.results).toEqual([{ tool: "annotate_image", status: "failed" }]);
    expect(second.observations[0]!.output).toBe("Telegram unavailable");
  });

  it("indexes metadata during media sync, including files already downloaded", async () => {
    const { deps, ctx, jpeg } = await fixture();
    const download = vi.fn().mockResolvedValue(jpeg);
    const client = { isRunning: true, fetchGroupMediaPaginated: vi.fn().mockResolvedValue({ items: [{ messageId: 8, mediaKind: "photo", fileName: "diagram.jpg", senderUserId: 1, senderName: "Tester", caption: "second diagram", createdAt: "2024-01-02T10:00:00Z", download }], pagesFetched: 1, hasMore: false }) } as any;
    const service = new GroupSyncService({ sandbox: deps.sandbox, memoryDb: deps.memoryDb!, mediaMemory: deps.mediaMemory, getMtproto: () => client });
    await service.downloadGroupMediaBatch(ctx.chatId, { resume: false });
    await service.downloadGroupMediaBatch(ctx.chatId, { resume: false });
    expect(deps.mediaMemory!.hasMessageId(ctx.chatId, 8)).toBe(true);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("keeps adjacent antecedents despite thread fragmentation and enforces discovery RBAC", () => {
    const adjacent = [{ speaker: "Bot", text: "I will mark the diagram" }, { speaker: "User", text: "do that" }];
    expect(mergeTurnContext(adjacent, [{ speaker: "Other", text: "Unrelated" }])).toEqual([{ speaker: "Other", text: "Unrelated" }, ...adjacent]);
    expect(discoverTools(["annotate_image", "write_file", "not_a_tool"], false)).toEqual(["annotate_image"]);
  });
});
