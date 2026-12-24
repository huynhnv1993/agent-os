import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import sharp from "sharp";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { MediaMemoryStore } from "../src/storage/media-memory.js";
import { EntityGraphStore } from "../src/storage/entity-graph.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { createMediaTaskState, type MediaRequest } from "../src/ai/media-request.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import type { ActionExecutionContext } from "../src/telegram/actions/types.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); vi.restoreAllMocks(); });

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "media-contract-"));
  const sandbox = new SandboxFs(dir);
  await sandbox.ensureRoot();
  const db = new GroupMemoryDb(sandbox);
  const media = new MediaMemoryStore(db);
  cleanup.push(async () => { db.closeAll(); await fs.rm(dir, { recursive: true, force: true }); });
  const chatId = -105;
  const target = media.recordPhoto(chatId, { telegramFileId: "target", messageId: 10, senderUserId: 101, senderName: "Uploader", caption: "portrait", detectedMemberIds: [202], faceCount: 3 });
  media.recordPhoto(chatId, { telegramFileId: "distractor", messageId: 11, senderUserId: 202, senderName: "Subject", caption: "portrait Subject", detectedMemberIds: [101], faceCount: 1 });
  const graph = new EntityGraphStore(db);
  graph.upsertPersonEntity(chatId, { userId: 101, displayName: "Uploader", username: "uploader" });
  graph.upsertPersonEntity(chatId, { userId: 202, displayName: "Subject", username: "subject" });
  const store = new KnowledgeStore(sandbox);
  vi.spyOn(store, "getGroupFaceGuardMode").mockResolvedValue("off");
  const audit = new AuditLogger(sandbox);
  const publisher = { publishPhoto: vi.fn(async (_api: unknown, request: any) => { request.onReceipt?.(901); return "sent"; }) } as any;
  const bbox = { x1: 260, y1: 40, x2: 300, y2: 100 };
  const slots = [{ index: 1, positionLabel: "bên trái", bbox: { x1: 30, y1: 40, x2: 70, y2: 100 }, match: null },
    { index: 2, positionLabel: "bên phải", bbox, match: { userId: 202, displayName: "Subject", username: "subject", confidence: "high", similarity: 0.8, bbox } }];
  const faceIdEngine = { extractFaces: vi.fn().mockResolvedValue(slots) } as any;
  const faceStore = { analyzeDetectedFaces: vi.fn().mockReturnValue(slots) } as any;
  const consent = { createPendingRequest: vi.fn().mockReturnValue({ promptText: "approval", keyboard: {} }) } as any;
  const executor = new ActionExecutor(sandbox, store, publisher, audit, undefined, undefined, undefined, undefined, undefined, db,
    undefined, undefined, undefined, faceIdEngine, faceStore, consent, graph, media);
  const jpeg = await sharp(Buffer.from('<svg width="400" height="160"><rect width="400" height="160" fill="blue"/><rect x="200" width="200" height="160" fill="red"/></svg>')).jpeg().toBuffer();
  const download = vi.fn().mockResolvedValue(jpeg);
  executor.setMtprotoPhotoDownloader(download);
  const api = { sendPhoto: vi.fn().mockResolvedValue({}), sendMessage: vi.fn().mockResolvedValue({}) } as any;
  const ctx: ActionExecutionContext = { chatId, messageId: 800, userId: 101, role: "member", botId: 999, isGroupChat: true, displayName: "Uploader", api,
    onImagePublished: vi.fn(),
    mediaTask: createMediaTaskState(), allowedActions: ["find_media", "search_photos", "publish_media", "load_media", "post_photo", "crop_face"], attemptedActionKeys: new Set() };
  return { sandbox, db, media, chatId, target, graph, store, publisher, faceIdEngine, faceStore, consent, executor, ctx, download };
}

const request: MediaRequest = { subjects: [{ kind: "person", name: "Subject" }], outputKind: "face" };
async function find(f: Awaited<ReturnType<typeof fixture>>, input: MediaRequest = request) {
  return f.executor.executeAll([{ type: "find_media", request: input, query: "portrait", limit: 3 }], f.ctx);
}

it("requires depicted subjects even when a wrong photo matches caption and uploader", async () => {
  const { media, chatId, target } = await fixture();
  expect(media.searchPhotos(chatId, { query: "portrait Subject", memberUserIds: [202], limit: 3 }).map(hit => hit.photo.id)).toEqual([target.id]);
});

it("applies all-subject and uploader include/exclude constraints before ranking", async () => {
  const f = await fixture();
  const selfie = f.media.recordPhoto(f.chatId, { telegramFileId: "selfie", senderUserId: 202, senderName: "Subject", detectedMemberIds: [202], faceCount: 1 });
  expect(f.media.searchPhotos(f.chatId, { memberUserIds: [202], senderUserId: 202 }).map(h => h.photo.id)).toEqual([selfie.id]);
  expect(f.media.searchPhotos(f.chatId, { memberUserIds: [202], excludedSenderUserIds: [202] }).map(h => h.photo.id)).toEqual([f.target.id]);
  expect(f.media.searchPhotos(f.chatId, { memberUserIds: [101, 202] })).toEqual([]);
});

it("finds a subject beyond the recency window without requiring a text hit", async () => {
  const f = await fixture();
  for (let i = 0; i < 240; i++) f.media.recordPhoto(f.chatId, { telegramFileId: `new-${i}`, senderUserId: 101, senderName: "Uploader", createdAt: "2099-01-01T00:00:00Z" });
  expect(f.media.searchPhotos(f.chatId, { memberUserIds: [202] }).map(h => h.photo.id)).toEqual([f.target.id]);
});

it("retains an older scene match when more than 230 eligible subject photos exist", async () => {
  const f = await fixture();
  for (let i = 0; i < 240; i++) f.media.recordPhoto(f.chatId, { telegramFileId: `eligible-${i}`, senderUserId: 101, senderName: "Uploader", detectedMemberIds: [202], createdAt: "2099-01-01T00:00:00Z" });
  expect(f.media.searchPhotos(f.chatId, { memberUserIds: [202], query: "portrait", limit: 1 }).map(h => h.photo.id)).toEqual([f.target.id]);
});

it("leaves ambiguous or missing identities unresolved without broad fallback", async () => {
  const f = await fixture();
  f.graph.upsertPersonEntity(f.chatId, { userId: 303, displayName: "Subject" });
  const result = await find(f);
  expect(JSON.parse(result.observations[0]!.output)).toMatchObject({ outcome: "needs_clarification", candidates: [], published: false });
  await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  expect(f.publisher.publishPhoto).not.toHaveBeenCalled();
  expect(f.download).not.toHaveBeenCalled();
});

it("legacy search returns evidence without publishing or inferring subjects from query names", async () => {
  const f = await fixture();
  const result = await f.executor.executeAll([{ type: "search_photos", query: "portrait Uploader", members: ["subject"], limit: 3 }], f.ctx);
  expect(JSON.parse(result.observations[0]!.output)).toMatchObject({ published: false, request: { subjectUserIds: [202] }, candidates: [{ artifactId: f.target.id }] });
  expect(f.publisher.publishPhoto).not.toHaveBeenCalled();
  expect(f.ctx.api.sendPhoto).not.toHaveBeenCalled();
});

it("publishes the confirmed face crop, not the original group photo or first face", async () => {
  const f = await fixture();
  await find(f);
  const result = await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  expect(result.observations[0]?.media).toMatchObject({ outcome: "fulfilled", outputKind: "face", subjectUserIds: [202], published: true });
  const sent = f.publisher.publishPhoto.mock.calls[0][1];
  expect(f.ctx.onImagePublished).toHaveBeenCalledExactlyOnceWith({ source: sent.source, artifactId: f.target.id, outputKind: "face", subjectUserIds: [202], senderUserId: 101 });
  expect(sent.telegramFileId).toBeUndefined();
  const image = await f.sandbox.resolveReadableImage(sent.source);
  const stats = await sharp(image.absolutePath).stats();
  expect(stats.channels[0]!.mean).toBeGreaterThan(240);
  expect(stats.channels[2]!.mean).toBeLessThan(15);
  expect((await sharp(image.absolutePath).metadata()).width).toBeLessThan(400);
});

it.each(["borderline", "candidate", "missing", "duplicate"])("does not send an unsupported face: %s", async mode => {
  const f = await fixture();
  const slots = f.faceStore.analyzeDetectedFaces();
  if (mode === "missing") slots[1].match = null;
  else if (mode === "duplicate") slots.push({ ...slots[1], index: 3 });
  else slots[1].match.confidence = mode;
  await find(f);
  const result = await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  expect(result.observations[0]?.media).toMatchObject({ outcome: "needs_clarification", published: false });
  expect(f.publisher.publishPhoto).not.toHaveBeenCalled();
});

it("reports pending consent and publishes only after approval", async () => {
  const f = await fixture();
  vi.mocked(f.store.getGroupFaceGuardMode).mockResolvedValue("strict" as any);
  await find(f);
  const result = await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  expect(result.observations[0]?.media).toMatchObject({ outcome: "pending_consent", published: false });
  expect(f.publisher.publishPhoto).not.toHaveBeenCalled();
  await f.consent.createPendingRequest.mock.calls[0][0].onApproved();
  await f.consent.createPendingRequest.mock.calls[0][0].onApproved();
  expect(f.publisher.publishPhoto).toHaveBeenCalledTimes(1);
  expect(f.ctx.onImagePublished).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: expect.stringMatching(/^outputs\/crop-face-/), outputKind: "face", subjectUserIds: [202] }));
});

it("does not count publication failures or foreign/stale candidates as fulfilled", async () => {
  const f = await fixture();
  await find(f, { ...request, outputKind: "original" });
  f.publisher.publishPhoto.mockRejectedValueOnce(new Error("publish denied"));
  const result = await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  expect(result.observations[0]?.media).toMatchObject({ outcome: "failed", published: false, stage: "publication" });
  expect(f.ctx.onImagePublished).not.toHaveBeenCalled();
  f.ctx.attemptedActionKeys = new Set();
  const retry = await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  expect(retry.observations[0]?.media).toMatchObject({ outcome: "already_attempted", published: false });
  const foreign = await f.executor.executeAll([{ type: "publish_media", artifactId: "foreign" }], f.ctx);
  expect(foreign.observations[0]?.media?.outcome).toBe("needs_clarification");
  expect(f.publisher.publishPhoto).toHaveBeenCalledTimes(1);
});

it("attributes an engine timeout to face inference and never calls the publisher", async () => {
  const f = await fixture();
  f.faceIdEngine.extractFaces.mockRejectedValueOnce(new Error("Model not ready"));
  await find(f);
  const result = await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  expect(result.observations[0]?.media).toMatchObject({ outcome: "failed", published: false, stage: "face_inference" });
  expect(f.publisher.publishPhoto).not.toHaveBeenCalled();
});

it("blocks alternate publishing while subject/output constraints are active", async () => {
  const f = await fixture();
  await find(f);
  const result = await f.executor.executeAll([{ type: "post_photo", source: "https://example.org/wrong.jpg" },
    { type: "crop_face", source: "uploads/wrong.jpg", faceIndex: 1 }], f.ctx);
  expect(result.results).toEqual([{ tool: "post_photo", status: "partial" }, { tool: "crop_face", status: "partial" }]);
  expect(f.publisher.publishPhoto).not.toHaveBeenCalled();
});

it("keeps request semantics when only the search text changes and deduplicates source/output", async () => {
  const f = await fixture();
  await find(f);
  await f.executor.executeAll([{ type: "find_media", query: "other scene", limit: 2 }], f.ctx);
  expect(f.ctx.mediaTask?.request?.input).toEqual(request);
  await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  f.ctx.attemptedActionKeys = new Set();
  const duplicate = await f.executor.executeAll([{ type: "publish_media", artifactId: f.target.id }], f.ctx);
  expect(duplicate.observations[0]?.media?.outcome).toBe("already_attempted");
  expect(f.publisher.publishPhoto).toHaveBeenCalledTimes(1);
});

it("a correction changes output requirements without excluding the subject's uploads", async () => {
  const f = await fixture();
  await find(f, { ...request, subjects: [], sender: { include: { kind: "person", name: "Subject" } }, outputKind: "original" });
  const result = await find(f);
  expect(JSON.parse(result.observations[0]!.output).request).toMatchObject({ subjectUserIds: [202], excludedSenderUserIds: [], input: { outputKind: "face" } });
  expect(f.ctx.mediaTask?.request?.senderUserId).toBeUndefined();
  expect(f.ctx.mediaTask?.candidates).toEqual(new Set([f.target.id]));
});

it("resolves a combined display reference without inventing an unrestricted sender", async () => {
  const f = await fixture();
  const result = await find(f, { subjects: [{ kind: "person", name: "Subject @subject" }], sender: null, outputKind: "face" });
  expect(JSON.parse(result.observations[0]!.output).request).toMatchObject({ subjectUserIds: [202], excludedSenderUserIds: [], unresolved: [] });
  expect(f.ctx.mediaTask?.request?.senderUserId).toBeUndefined();
});
