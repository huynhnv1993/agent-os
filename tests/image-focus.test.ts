import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";
import { ImageFocusStore, isFocusedImageEdit } from "../src/ai/image-focus.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import type { ActionExecutionContext } from "../src/telegram/actions/types.js";
import { createMediaTaskState } from "../src/ai/media-request.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); vi.restoreAllMocks(); });
const scope = { chatId: -100, userId: 101, topicId: 7 };
const image = { source: "outputs/crop.jpg", outputKind: "face" as const, subjectUserIds: [202], senderUserId: 303 };

it("isolates output focus by chat, requester and topic and expires without sliding on reads", () => {
  const store = new ImageFocusStore(1000);
  store.set(scope, store.beginTurn(0), image, 0);
  expect(store.get(scope, 500)).toEqual(image);
  for (const other of [{ ...scope, chatId: -200 }, { ...scope, userId: 202 }, { ...scope, topicId: 8 }]) expect(store.get(other, 500)).toBeUndefined();
  expect(store.get(scope, 1000)).toBeUndefined();
});

it("retains newer selections when older consent callbacks complete and bounds retained contexts", () => {
  const store = new ImageFocusStore(1000, 2);
  const old = store.beginTurn(0);
  const next = store.beginTurn(1);
  store.set(scope, next, { source: "uploads/new.jpg" }, 2);
  store.set(scope, old, image, 3);
  expect(store.get(scope, 4)).toEqual({ source: "uploads/new.jpg" });
  store.set(scope, store.beginTurn(5), undefined, 5);
  store.set(scope, old, image, 6);
  expect(store.get(scope, 7)).toBeUndefined();
  store.set(scope, old, image, 2000);
  expect(store.get(scope, 2000)).toBeUndefined();
  for (const userId of [1, 2, 3]) store.set({ ...scope, userId }, store.beginTurn(2001), image, 2001);
  expect(store.get({ ...scope, userId: 1 }, 2002)).toBeUndefined();
  expect(store.get({ ...scope, userId: 3 }, 2002)).toEqual(image);
});

it("requires exact output and compatible retrieval evidence for an edit exemption", () => {
  const request = { input: { subjects: [{ kind: "self" as const }], outputKind: "face" as const }, subjectUserIds: [202], excludedSenderUserIds: [], unresolved: [] };
  expect(isFocusedImageEdit(image.source, image, request)).toBe(true);
  expect(isFocusedImageEdit("outputs/other.jpg", image, request)).toBe(false);
  expect(isFocusedImageEdit(image.source, image, { ...request, subjectUserIds: [101] })).toBe(false);
  expect(isFocusedImageEdit(image.source, { ...image, outputKind: "original" }, request)).toBe(false);
  expect(isFocusedImageEdit(image.source, image, { ...request, senderUserId: 101 })).toBe(false);
  expect(isFocusedImageEdit(image.source, image, { ...request, excludedSenderUserIds: [303] })).toBe(false);
});

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "image-focus-"));
  cleanup.push(() => fs.rm(dir, { recursive: true, force: true }));
  const sandbox = new SandboxFs(dir);
  await sandbox.ensureRoot();
  const bytes = await sharp({ create: { width: 100, height: 100, channels: 3, background: "blue" } }).jpeg().toBuffer();
  for (const name of [image.source, "outputs/edited.jpg"]) await sandbox.writeBinaryFile(name, bytes, 100_000);
  const store = new KnowledgeStore(sandbox);
  vi.spyOn(store, "getGroupFaceGuardMode").mockResolvedValue("full");
  const publisher = { publishPhoto: vi.fn().mockResolvedValue("sent") } as any;
  const generator = { editAndSave: vi.fn().mockResolvedValue({ relativePath: "outputs/edited.jpg", bytes: bytes.length, durationMs: 1 }) } as any;
  const engine = { extractFaces: vi.fn().mockResolvedValue([]) } as any;
  const faceStore = { hasAnyTemplates: () => true, identifyFaces: vi.fn().mockReturnValue([{ userId: 202, displayName: "Fixture", confidence: "high" }]) } as any;
  const consent = { createPendingRequest: vi.fn().mockReturnValue({ promptText: "consent", keyboard: {} }) } as any;
  const executor = new ActionExecutor(sandbox, store, publisher, new AuditLogger(sandbox), generator,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, engine, faceStore, consent);
  const ctx: ActionExecutionContext = { ...scope, botId: 999, isGroupChat: true, displayName: "Requester", role: "member",
    api: { sendMessage: vi.fn().mockResolvedValue({}) } as any, focusedImage: image, onImagePublished: vi.fn(), allowedActions: ["edit_photo"],
    mediaTask: { ...createMediaTaskState(), request: { input: { subjects: [], outputKind: "face" }, subjectUserIds: [202], excludedSenderUserIds: [], unresolved: [] } } };
  return { executor, ctx, generator, engine, publisher, consent, store };
}

it("edits the established crop after fresh consent and records the delivered edit for chaining", async () => {
  const f = await fixture();
  const result = await f.executor.executeAll([{ type: "edit_photo", source: image.source, prompt: "Add a moustache" }], f.ctx);
  expect(result.results).toEqual([{ tool: "edit_photo", status: "partial" }]);
  expect(f.generator.editAndSave).not.toHaveBeenCalled();
  expect(f.ctx.onImagePublished).not.toHaveBeenCalled();
  const approved = f.consent.createPendingRequest.mock.calls[0][0].onApproved;
  await approved();
  await approved();
  expect(f.generator.editAndSave).toHaveBeenCalledExactlyOnceWith({ sourceRelativePath: image.source, prompt: "Add a moustache" });
  expect(f.publisher.publishPhoto).toHaveBeenCalledTimes(1);
  expect(f.ctx.onImagePublished).toHaveBeenCalledExactlyOnceWith({ ...image, source: "outputs/edited.jpg" });
});

it("keeps focus unchanged on failed send and fails closed when consent verification fails", async () => {
  const f = await fixture();
  f.engine.extractFaces.mockRejectedValueOnce(new Error("engine unavailable"));
  const result = await f.executor.executeAll([{ type: "edit_photo", source: image.source, prompt: "Add a hat" }], f.ctx);
  expect(result.results).toEqual([{ tool: "edit_photo", status: "failed" }]);
  expect(f.generator.editAndSave).not.toHaveBeenCalled();
  vi.mocked(f.store.getGroupFaceGuardMode).mockResolvedValue("off");
  f.publisher.publishPhoto.mockRejectedValueOnce(new Error("send failed"));
  await f.executor.executeAll([{ type: "edit_photo", source: image.source, prompt: "Add a scarf" }], f.ctx);
  expect(f.generator.editAndSave).toHaveBeenCalledTimes(1);
  expect(f.ctx.onImagePublished).not.toHaveBeenCalled();
});

it("does not use focused output to bypass an explicit request for another subject", async () => {
  const f = await fixture();
  f.ctx.mediaTask!.request!.subjectUserIds = [101];
  const result = await f.executor.executeAll([{ type: "edit_photo", source: image.source, prompt: "Add a hat" }], f.ctx);
  expect(result.results).toEqual([{ tool: "edit_photo", status: "partial" }]);
  expect(f.generator.editAndSave).not.toHaveBeenCalled();
  expect(f.consent.createPendingRequest).not.toHaveBeenCalled();
});
