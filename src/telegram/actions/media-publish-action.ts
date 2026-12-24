import { DeliveryReceiptStore, type DeliveryReservation } from "../../storage/delivery-receipts.js";
import { InputFile } from "grammy";
import type { AiAction } from "../../ai/action-schema.js";
import type { MediaExecutionEvidence } from "../../ai/media-request.js";
import type { FaceMatchResult, FaceSlotAnalysis } from "../../storage/face-store.js";
import { cropFaceSlotsToSandbox } from "../photo-tools.js";
import { resolveStoredPhotoSource } from "./media-retrieval-actions.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "./types.js";

/** Source selection is proposed by the model; eligibility and final artifact creation are verified here. */
export async function handleMediaPublishAction(action: Extract<AiAction, { type: "publish_media" }>, ctx: ActionExecutionContext,
  deps: ActionHandlerDeps, state: ActionMutableState): Promise<void> {
  const task = ctx.mediaTask;
  const request = task?.request;
  let stage: NonNullable<MediaExecutionEvidence["stage"]> = "validate";
  let stageStarted = Date.now();
  const beginStage = (next: NonNullable<MediaExecutionEvidence["stage"]>) => { stage = next; stageStarted = Date.now(); };
  const report = async (outcome: MediaExecutionEvidence["outcome"], reason: string, outputSource?: string) => {
    const media: MediaExecutionEvidence = { outcome, artifactId: action.artifactId, published: outcome === "fulfilled", stage, stageElapsedMs: Date.now() - stageStarted,
      ...(request ? { outputKind: request.input.outputKind, subjectUserIds: request.subjectUserIds } : {}),
      ...(outputSource ? { outputSource } : {}) };
    state.observations.push({ tool: action.type, status: outcome === "fulfilled" ? "success" : outcome === "failed" ? "failed" : "partial",
      media, output: JSON.stringify({ ...media, reason }) });
    // Delivery has already happened at this boundary; an audit failure must not invite a duplicate send.
    await deps.audit.log({ chatId: ctx.chatId, userId: ctx.userId, role: ctx.role, action: "ai:publish_media",
      target: action.artifactId, status: outcome === "failed" ? "error" : "allowed", detail: JSON.stringify({ ...media, reason }) }).catch(() => undefined);
  };
  if (!request || !task || request.unresolved.length || !task.candidates.has(action.artifactId)) {
    await report("needs_clarification", "Cần find_media với yêu cầu rõ ràng và chọn artifact trong kết quả hiện tại.");
    return;
  }
  const photo = deps.mediaMemory?.getPhotoById(ctx.chatId, action.artifactId);
  if (!photo) { await report("not_found", "Nguồn ảnh không còn trong chỉ mục của nhóm hiện tại."); return; }
  if (!request.subjectUserIds.every(id => photo.detectedMemberIds.includes(id))
    || (request.senderUserId !== undefined && photo.senderUserId !== request.senderUserId)
    || request.excludedSenderUserIds.includes(photo.senderUserId)) {
    await report("needs_clarification", "Metadata nguồn không đáp ứng điều kiện chủ thể/người gửi.");
    return;
  }
  const key = JSON.stringify([photo.id, request.input.outputKind, [...request.subjectUserIds].sort((a, b) => a - b)]);
  if (task.publicationKeys.has(key)) { await report("already_attempted", "Nguồn/đầu ra này đã được thử gửi hoặc đang chờ duyệt trong lượt. Xem outcome trước đó, không suy ra đã gửi thành công và không gửi lặp."); return; }

  const receipts = new DeliveryReceiptStore(deps.sandbox);
  let reservation: DeliveryReservation | null = null;
  try {
    let source: string | undefined;
    let faceSelection: FaceSlotAnalysis[] | undefined;
    let confirmedOthers: FaceMatchResult[] = [];
    if (request.input.outputKind === "face") {
      if (request.subjectUserIds.length !== 1 || !deps.faceIdEngine || !deps.faceStore) {
        await report("needs_clarification", "Chưa có engine/hồ sơ xác định duy nhất khuôn mặt mục tiêu."); return;
      }
      beginStage("load_source");
      source = await resolveStoredPhotoSource(photo, ctx, deps);
      const image = await deps.sandbox.resolveReadableImage(source);
      beginStage("face_inference");
      const faces = await deps.faceIdEngine.extractFaces(image.absolutePath);
      const slots = deps.faceStore.analyzeDetectedFaces(faces, { includeBorderline: true, includeCandidate: true });
      const matches = slots.filter(slot => slot.match?.userId === request.subjectUserIds[0]);
      if (matches.length !== 1 || matches[0]!.match?.confidence !== "high") {
        await report("needs_clarification", "Chưa có đúng một khuôn mặt được xác nhận; không chọn mặt đầu tiên hay suy ra từ người gửi."); return;
      }
      const match = matches[0]!.match!;
      confirmedOthers = match.userId !== ctx.userId ? [match] : [];
      faceSelection = matches;
    } else if (photo.telegramFileId.startsWith("mtproto:")) {
      beginStage("load_source");
      source = await resolveStoredPhotoSource(photo, ctx, deps);
    }
    let sendStarted = false;
    const publish = async (deferred = false) => {
      if (sendStarted) return;
      if (!deferred && ctx.deadlineMs !== undefined && Date.now() >= ctx.deadlineMs) throw new Error("Hết ngân sách trước khi gửi ảnh.");
      reservation ??= await receipts.reserve(ctx, "publish_media", key, { sourceArtifactId: photo.id,
        sourceMessageId: photo.messageId, outputKind: request.input.outputKind, subjectUserIds: request.subjectUserIds });
      if (!reservation) { await report("already_attempted", "Có biên nhận durable; cần đối soát trước khi gửi lại."); return; }
      sendStarted = true;
      if (faceSelection && source) {
        beginStage("prepare_output");
        const image = await deps.sandbox.resolveReadableImage(source);
        const cropped = await cropFaceSlotsToSandbox(deps.sandbox, image.absolutePath, faceSelection);
        source = cropped[0]?.relativePath;
        if (!source || cropped.length !== 1) throw new Error("Không tạo được đúng một ảnh khuôn mặt.");
      }
      if (!deferred && ctx.deadlineMs !== undefined && Date.now() >= ctx.deadlineMs) throw new Error("Hết ngân sách sau khi chuẩn bị ảnh; chưa gửi.");
      const caption = `${request.input.outputKind === "face" ? "✂️ Ảnh khuôn mặt" : "🖼️ Ảnh gốc"} từ tin nhắn #${photo.messageId ?? "?"}`;
      beginStage("publication");
      let receiptId: number | undefined;
      if (ctx.isGroupChat) {
        await deps.publisher.publishPhoto(ctx.api, { targetChatId: ctx.chatId, botId: ctx.botId,
          ...(source ? { source } : { telegramFileId: photo.telegramFileId }), caption, allowInternalDotBot: false, onReceipt: id => { receiptId = id; } });
      } else {
        const file = source ? new InputFile((await deps.sandbox.resolveReadableImage(source)).absolutePath) : photo.telegramFileId;
        const receipt = await ctx.api.sendPhoto(ctx.chatId, file, { caption });
        if (receipt && typeof receipt === "object" && "message_id" in receipt && typeof receipt.message_id === "number") receiptId = receipt.message_id;
      }
      await receipts.finish(reservation, "delivered", receiptId === undefined ? [] : [receiptId], {
        sourceArtifactId: photo.id, sourceMessageId: photo.messageId, outputKind: request.input.outputKind,
        subjectUserIds: request.subjectUserIds, outputSource: source ?? `telegram:${photo.id}` });
      ctx.focusedImage = { ...(source ? { source } : { telegramFileId: photo.telegramFileId }),
        artifactId: photo.id, outputKind: request.input.outputKind,
        subjectUserIds: request.input.outputKind === "face" ? request.subjectUserIds : photo.detectedMemberIds,
        senderUserId: photo.senderUserId };
      try { ctx.onImagePublished?.(ctx.focusedImage); } catch { /* Confirmed receipt must not trigger retry. */ }
      await report("fulfilled", "Đã gửi artifact đúng loại đầu ra với bằng chứng nguồn đã kiểm tra.", source ?? `telegram:${photo.id}`);
    };

    if (ctx.isGroupChat && confirmedOthers.length && await deps.store.getGroupFaceGuardMode(ctx.chatId) !== "off") {
      beginStage("consent");
      if (!deps.faceConsent) { await report("needs_clarification", "Cơ chế xin phép khuôn mặt chưa sẵn sàng."); return; }
      reservation = await receipts.reserve(ctx, "publish_media", key, { sourceArtifactId: photo.id,
        sourceMessageId: photo.messageId, outputKind: request.input.outputKind, subjectUserIds: request.subjectUserIds }, "pending_consent");
      if (!reservation) { await report("already_attempted", "Yêu cầu đã có biên nhận/chờ consent; cần đối soát trước khi thử lại."); return; }
      task.publicationKeys.add(key);
      const { promptText, keyboard } = deps.faceConsent.createPendingRequest({ chatId: ctx.chatId, requesterUserId: ctx.userId,
        requesterName: ctx.displayName, actionKind: "ai_edit", requestSummary: "Gửi ảnh khuôn mặt từ ảnh lịch sử đã xác định",
        matchedOthers: confirmedOthers, onApproved: async () => {
          try { await receipts.approveConsent(reservation!); await publish(true); } catch (err) {
            if (reservation) await receipts.finish(reservation, "unknown", []).catch(() => undefined);
            await report("failed", err instanceof Error ? err.message : String(err));
            await ctx.api.sendMessage(ctx.chatId, "Không gửi được ảnh sau khi duyệt; chưa hoàn tất yêu cầu.").catch(() => undefined);
          }
        } });
      await ctx.api.sendMessage(ctx.chatId, promptText, { reply_markup: keyboard });
      await report("pending_consent", "Đã xin phép, chưa gửi ảnh và chưa hoàn tất yêu cầu.");
      return;
    }
    task.publicationKeys.add(key);
    await publish();
  } catch (err) {
    if (reservation) await receipts.finish(reservation, "unknown", []).catch(() => undefined);
    await report("failed", err instanceof Error ? err.message : String(err));
  }
}
