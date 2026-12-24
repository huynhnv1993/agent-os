import type { AiAction } from "../../ai/action-schema.js";
import { prepareImageInput } from "../../ai/image-input.js";
import { createMediaTaskState, resolveMediaRequest } from "../../ai/media-request.js";
import type { IndexedGroupPhoto } from "../../storage/media-memory.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "./types.js";

export async function handleMediaRetrievalAction(
  action: Extract<AiAction, { type: "find_media" | "load_media" }>,
  ctx: ActionExecutionContext, deps: ActionHandlerDeps, state: ActionMutableState,
): Promise<void> {
  if (!deps.mediaMemory) throw new Error("Chỉ mục media chưa sẵn sàng.");
  if (action.type === "find_media") {
    const task = ctx.mediaTask ??= createMediaTaskState();
    task.request = resolveMediaRequest(action.request ?? task.request?.input ?? { subjects: [], outputKind: "original" }, ctx.chatId, ctx.userId, deps.entityGraph);
    task.candidates.clear();
    const request = task.request;
    if (request.unresolved.length > 0) {
      state.observations.push({ tool: action.type, status: "partial", output: JSON.stringify({ outcome: "needs_clarification", request, candidates: [], published: false }) });
      return;
    }
    const hits = deps.mediaMemory.searchPhotos(ctx.chatId, { query: action.query, limit: action.limit,
      memberUserIds: request.subjectUserIds, senderUserId: request.senderUserId, excludedSenderUserIds: request.excludedSenderUserIds });
    for (const hit of hits) task.candidates.add(hit.photo.id);
    state.observations.push({ tool: action.type, status: "success", availableActions: hits.length ? ["publish_media"] : [], output: JSON.stringify({
      outcome: hits.length ? "candidates_found" : "not_found", request, published: false,
      candidates: hits.map(({ photo, score, matchReason }) => ({ artifactId: photo.id, messageId: photo.messageId,
        createdAt: photo.createdAt, caption: photo.caption, description: photo.sceneSummary, score, matchReason,
        sender: { userId: photo.senderUserId, name: photo.senderName },
        evidence: { source: "group_media_index", subjectUserIds: photo.detectedMemberIds, faceCount: photo.faceCount,
          subjectMatch: request.subjectUserIds.length ? "satisfied" : "unknown", faceLocation: "unknown" } })),
      coverage: "Chỉ tìm trong ảnh đã lập chỉ mục. Thiếu tag là chưa biết, không chứng minh người vắng mặt. Dùng history/load để điều tra thêm; không gửi ảnh chưa đủ bằng chứng.",
    }) });
    await deps.audit.log({ chatId: ctx.chatId, userId: ctx.userId, role: ctx.role, action: "ai:find_media", status: "allowed",
      detail: JSON.stringify({ subjectUserIds: request.subjectUserIds, senderUserId: request.senderUserId,
        excludedSenderUserIds: request.excludedSenderUserIds, outputKind: request.input.outputKind, candidates: hits.map(hit => hit.photo.id) }) });
    return;
  }

  const photo = deps.mediaMemory.getPhotoById(ctx.chatId, action.artifactId);
  if (!photo || !photo.messageId) throw new Error("Không tìm thấy ảnh có nguồn tin nhắn trong nhóm hiện tại.");
  if ((ctx.viewedImagePaths?.length ?? 0) >= 3) throw new Error("Đã đạt giới hạn 3 ảnh trong lượt này.");
  const source = await resolveStoredPhotoSource(photo, ctx, deps);
  const image = await prepareImageInput(deps.sandbox, source, photo.id);
  state.observations.push({ tool: action.type, status: "success", image, output: JSON.stringify({
    artifactId: photo.id, source: image.relativePath, width: image.width, height: image.height,
    messageId: photo.messageId, imageLoaded: true, published: false,
  }) });
}

export async function resolveStoredPhotoSource(photo: Pick<IndexedGroupPhoto, "messageId" | "createdAt">, ctx: ActionExecutionContext, deps: ActionHandlerDeps): Promise<string> {
  if (!photo.messageId) throw new Error("Ảnh chưa có nguồn tin nhắn để tải.");
  const folder = `downloads/${String(ctx.chatId).replace("-", "m")}/photo/${photo.createdAt.slice(0, 7)}`;
  const prefix = `${photo.createdAt.slice(0, 10)}_msg${photo.messageId}_`;
  const entries = await deps.sandbox.listDir(folder, { maxEntries: 5000 }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  let source = entries.find((entry) => entry.type === "file" && entry.name.startsWith(prefix))?.relativePath;
  if (!source) {
    const data = await deps.downloadMtprotoPhoto?.(ctx.chatId, photo.messageId);
    if (!data?.length) throw new Error("Ảnh chưa có trên đĩa và không tải được từ Telegram.");
    source = `${folder}/${prefix}retrieved.jpg`;
    await deps.sandbox.writeBinaryFile(source, data, 10 * 1024 * 1024);
  }
  return source;
}
