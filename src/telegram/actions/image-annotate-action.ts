import { InputFile } from "grammy";
import type { AiAction } from "../../ai/action-schema.js";
import { annotateImageToSandbox } from "../photo-tools.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "./types.js";

export type ImageAnnotateAction = Extract<AiAction, { type: "annotate_image" }>;

/**
 * Executes pixel-faithful vector diagram/photo annotation (`annotate_image`)
 * using `sharp` + SVG overlay without generative AI distortion.
 */
export async function handleImageAnnotateAction(
  action: ImageAnnotateAction,
  execCtx: ActionExecutionContext,
  deps: ActionHandlerDeps,
  state: ActionMutableState,
): Promise<void> {
  const { lines } = state;
  const srcImg = await deps.sandbox.resolveReadableImage(action.source);
  if (execCtx.allowedActions && !execCtx.viewedImagePaths?.includes(srcImg.relativePath)) {
    throw new Error("Phải load_media hoặc nạp ảnh đính kèm thật trước khi chọn tọa độ chú thích.");
  }
  const annotated = await annotateImageToSandbox(
    deps.sandbox,
    srcImg.absolutePath,
    action.annotations,
  );

  const defaultCaption = `📌 Đã khoanh vùng & chú thích ${annotated.annotationCount} điểm trực tiếp lên ảnh: ${action.annotations
    .slice(0, 5)
    .map((a, idx) => `#${idx + 1} ${a.label}`)
    .join(", ")}`;
  const finalCaption = action.caption?.trim() || defaultCaption;

  if (execCtx.isGroupChat) {
    await deps.publisher.publishPhoto(execCtx.api, {
      targetChatId: execCtx.chatId,
      botId: execCtx.botId,
      source: annotated.relativePath,
      caption: finalCaption,
      allowInternalDotBot: false,
    });
  } else {
    await execCtx.api.sendPhoto(execCtx.chatId, new InputFile(annotated.absolutePath), {
      caption: finalCaption.slice(0, 1024),
    });
  }

  await deps.audit.log({
    chatId: execCtx.chatId,
    userId: execCtx.userId,
    ...(execCtx.username ? { username: execCtx.username } : {}),
    role: execCtx.role,
    action: "ai:annotate_image",
    target: `${action.source} -> ${annotated.relativePath}`,
    status: "allowed",
    detail: `annotations=${annotated.annotationCount}`,
  });

  lines.push(`📌 Đã khoanh & đánh dấu ${annotated.annotationCount} vị trí trực quan lên ảnh gốc.`);
  state.observations.push({ tool: action.type, status: "success", output: JSON.stringify({
    published: true, source: action.source, output: annotated.relativePath, annotations: annotated.annotationCount,
  }) });
}
