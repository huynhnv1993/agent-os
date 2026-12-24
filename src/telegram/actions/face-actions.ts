import { InputFile } from "grammy";
import type { AiAction } from "../../ai/action-schema.js";
import { calibrateFaceConfidencePct } from "../../storage/face-store.js";
import { normalizeVietnameseSearchText } from "../../storage/group-memory-db.js";
import {
  annotateFaceSlotsToSandbox,
  cropFaceSlotsToSandbox,
  resolveCropTargetSlots,
} from "../photo-tools.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "./types.js";

export type FaceAction = Extract<
  AiAction,
  { type: "crop_face" | "register_face" | "annotate_faces" }
>;

export async function handleFaceAction(
  action: FaceAction,
  execCtx: ActionExecutionContext,
  deps: ActionHandlerDeps,
  state: ActionMutableState,
): Promise<void> {
  const { lines, isAdmin } = state;

  switch (action.type) {
    case "crop_face": {
      const observe = (outcome: "fulfilled" | "needs_clarification" | "pending_consent", reason: string) => {
        state.observations.push({ tool: action.type, status: outcome === "fulfilled" ? "success" : "partial",
          output: JSON.stringify({ outcome, outputKind: "face", source: action.source, published: outcome === "fulfilled", reason }) });
      };
      if (!deps.faceIdEngine) {
        lines.push("⚠️ Engine nhận diện & cắt khuôn mặt cục bộ chưa được kích hoạt.");
        observe("needs_clarification", "face_engine_unavailable");
        return;
      }
      const srcImg = await deps.sandbox.resolveReadableImage(action.source);
      const detected =
        execCtx.cachedImagePath === action.source && execCtx.cachedDetectedFaces
          ? execCtx.cachedDetectedFaces
          : await deps.faceIdEngine.extractFaces(srcImg.absolutePath);
      if (detected.length === 0) {
        lines.push("🔎 Không tìm thấy khuôn mặt nào trong ảnh để cắt.");
        observe("needs_clarification", "no_faces");
        return;
      }

      const slots = deps.faceStore
        ? deps.faceStore.analyzeDetectedFaces(detected, {
            includeBorderline: true,
            includeCandidate: true,
          })
        : [...detected]
            .sort((a, b) => a.bbox.x1 - b.bbox.x1)
            .map((f, idx, arr) => ({
              index: idx + 1,
              positionLabel: (arr.length === 1
                ? "chính giữa"
                : idx === 0
                  ? "bên trái"
                  : idx === arr.length - 1
                    ? "bên phải"
                    : "ở giữa") as "bên trái" | "ở giữa" | "bên phải" | "chính giữa",
              bbox: f.bbox,
              match: null,
            }));

      const resolution = resolveCropTargetSlots(slots, {
        target: action.target,
        faceIndex: action.faceIndex,
        senderUserId: execCtx.userId,
        senderUsername: execCtx.username,
        senderDisplayName: execCtx.displayName,
      });

      if (resolution.selected.length === 0) {
        observe("needs_clarification", resolution.reason);
        const slotHints = slots
          .map((s) => {
            const who = s.match
              ? `${s.match.username ? `@${s.match.username}` : s.match.displayName} (${calibrateFaceConfidencePct(s.match.similarity)}%)`
              : "chưa có hồ sơ";
            return `Mặt #${s.index} (${s.positionLabel}): ${who}`;
          })
          .join("; ");
        lines.push(
          `🔎 Không xác định được khuôn mặt mục tiêu để cắt (${resolution.reason}). Các mặt hiện có: ${slotHints}.`,
        );
        return;
      }

      const executeCropAndSend = async () => {
        const croppedList = await cropFaceSlotsToSandbox(
          deps.sandbox,
          srcImg.absolutePath,
          resolution.selected,
          action.paddingRatio ?? 0.45,
        );
        for (const item of croppedList) {
          const defaultCap = item.slot.match
            ? `✂️ Ảnh cắt khuôn mặt #${item.slot.index} (${item.slot.positionLabel} — ${item.slot.match.username ? `@${item.slot.match.username}` : item.slot.match.displayName})`
            : `✂️ Ảnh cắt khuôn mặt #${item.slot.index} (${item.slot.positionLabel})`;
          const finalCaption =
            croppedList.length === 1 && action.caption?.trim() ? action.caption.trim() : defaultCap;
          if (execCtx.isGroupChat) {
            await deps.publisher.publishPhoto(execCtx.api, {
              targetChatId: execCtx.chatId,
              botId: execCtx.botId,
              source: item.relativePath,
              caption: finalCaption,
              allowInternalDotBot: false,
            });
          } else {
            await execCtx.api.sendPhoto(execCtx.chatId, new InputFile(item.absolutePath), {
              caption: finalCaption.slice(0, 1024),
            });
          }
        }
        await deps.audit.log({
          chatId: execCtx.chatId,
          userId: execCtx.userId,
          ...(execCtx.username ? { username: execCtx.username } : {}),
          role: execCtx.role,
          action: "ai:crop_face",
          target: `${action.source} -> ${croppedList.map((c) => c.relativePath).join(",")}`,
          status: "allowed",
          detail: `${croppedList.length} face(s) (${resolution.reason})`,
        });
        return croppedList;
      };

      // Biometric Consent Gate: cropping another CONFIRMED registered member's face requires their or Bot Owner's approval
      if (execCtx.isGroupChat && deps.faceConsent) {
        const guardMode = await deps.store.getGroupFaceGuardMode(execCtx.chatId);
        if (guardMode !== "off") {
          const matchedOthers = resolution.selected
            .map((s) => s.match)
            .filter(
              (m): m is NonNullable<typeof m> =>
                Boolean(m && m.confidence === "high" && m.userId !== execCtx.userId),
            );
          if (matchedOthers.length > 0) {
            const { promptText, keyboard } = deps.faceConsent.createPendingRequest({
              chatId: execCtx.chatId,
              requesterUserId: execCtx.userId,
              requesterName: execCtx.displayName,
              actionKind: "ai_edit",
              requestSummary:
                action.caption || `cắt (crop) ảnh khuôn mặt (${action.target ?? "mặt đã chọn"})`,
              matchedOthers,
              onApproved: async () => {
                try {
                  await executeCropAndSend();
                } catch (deferErr) {
                  await execCtx.api
                    .sendMessage(
                      execCtx.chatId,
                      `❌ Không thể cắt ảnh sau khi được duyệt: ${deferErr instanceof Error ? deferErr.message : String(deferErr)}`,
                    )
                    .catch(() => undefined);
                }
              },
            });
            await execCtx.api.sendMessage(execCtx.chatId, promptText, {
              reply_markup: keyboard,
              ...(execCtx.messageId ? { reply_parameters: { message_id: execCtx.messageId } } : {}),
            });
            await deps.audit.log({
              chatId: execCtx.chatId,
              userId: execCtx.userId,
              ...(execCtx.username ? { username: execCtx.username } : {}),
              role: execCtx.role,
              action: "ai:crop_face_consent_hold",
              target: matchedOthers.map((m) => `user:${m.userId}`).join(","),
              status: "allowed",
            });
            lines.push(
              "🛡️ Ảnh cắt có khuôn mặt thành viên khác — đã gửi thẻ xin phép để chính chủ (hoặc chủ bot) bấm duyệt trước khi gửi.",
            );
            observe("pending_consent", "awaiting_approval");
            return;
          }
        }
      }

      const cropped = await executeCropAndSend();
      observe("fulfilled", `sent=${cropped.length}`);
      lines.push(`✂️ Đã cắt & gửi ${cropped.length} ảnh khuôn mặt sắc nét từ ảnh gốc.`);
      return;
    }

    case "register_face": {
      if (!deps.faceIdEngine || !deps.faceStore) {
        lines.push("⚠️ Engine đăng ký khuôn mặt sinh trắc học cục bộ chưa được kích hoạt.");
        return;
      }

      const rawTarget = action.target.trim();
      const normTarget = normalizeVietnameseSearchText(rawTarget)
        .replace(/^@+/, "")
        .replace(/^(?:anh|chi|em|sep|ban|ong|ba|chu\s+tit)\s+/i, "")
        .trim();
      const selfAliases = new Set(["self", "me", "toi", "anh", "em", "minh", "tao", "tui"]);

      let targetUserId: number | null = null;
      let targetUsername: string | undefined;
      let targetDisplayName = rawTarget;

      if (selfAliases.has(normalizeVietnameseSearchText(rawTarget).replace(/^@+/, ""))) {
        targetUserId = execCtx.userId;
        targetUsername = execCtx.username;
        targetDisplayName = execCtx.displayName;
      } else if (deps.memberRoster) {
        const members = await deps.memberRoster.getMembers(execCtx.chatId);
        const matchedMember =
          members.find((m) => {
            const u = m.username ? normalizeVietnameseSearchText(m.username) : "";
            return u.length > 0 && u === normTarget;
          }) ??
          members.find((m) => {
            const u = m.username ? normalizeVietnameseSearchText(m.username) : "";
            const d = normalizeVietnameseSearchText(m.displayName);
            const tokens = d.split(/\s+/).filter(Boolean);
            return (
              (u.length > 0 && (u.includes(normTarget) || normTarget.includes(u))) ||
              d === normTarget ||
              tokens.includes(normTarget) ||
              (normTarget.length >= 3 && d.includes(normTarget))
            );
          });

        if (matchedMember) {
          targetUserId = matchedMember.userId;
          targetUsername = matchedMember.username;
          targetDisplayName = matchedMember.displayName;
        }
      }

      if (targetUserId === null) {
        lines.push(
          `⚠️ Không tìm thấy thành viên "${rawTarget}" trong danh bạ nhóm. Hãy nhắc kèm @username (hoặc dùng \`/face register @username\`).`,
        );
        return;
      }

      const registeringForOther = targetUserId !== execCtx.userId;
      if (registeringForOther && !isAdmin) {
        lines.push(
          "⛔ Chỉ Admin nhóm hoặc Chủ bot mới được đăng ký mẫu khuôn mặt cho thành viên khác. Thành viên thường chỉ có thể đăng ký cho chính mình.",
        );
        return;
      }

      const srcImg = await deps.sandbox.resolveReadableImage(action.source);
      const detected =
        execCtx.cachedImagePath === action.source && execCtx.cachedDetectedFaces
          ? execCtx.cachedDetectedFaces
          : await deps.faceIdEngine.extractFaces(srcImg.absolutePath);
      if (detected.length === 0) {
        lines.push("⚠️ Không phát hiện thấy khuôn mặt rõ nét nào trong ảnh để đăng ký.");
        return;
      }

      const sorted = [...detected].sort((a, b) => a.bbox.x1 - b.bbox.x1);
      let chosenFace = sorted[0]!;
      if (action.faceIndex !== undefined) {
        const byIdx = sorted[action.faceIndex - 1];
        if (!byIdx) {
          lines.push(
            `⚠️ Ảnh chỉ có ${sorted.length} khuôn mặt (trái → phải), không có vị trí số ${action.faceIndex}.`,
          );
          return;
        }
        chosenFace = byIdx;
      } else if (sorted.length > 1) {
        lines.push(
          `⚠️ Ảnh có tới ${sorted.length} khuôn mặt nên chưa thể tự chọn 1 người. Hãy chỉ rõ vị trí từ trái sang phải (1 đến ${sorted.length}) để lưu chính xác cho ${targetUsername ? `@${targetUsername}` : targetDisplayName}.`,
        );
        return;
      }

      const fw = chosenFace.bbox.x2 - chosenFace.bbox.x1;
      const fh = chosenFace.bbox.y2 - chosenFace.bbox.y1;
      if (chosenFace.score < 0.6 || fw < 32 || fh < 32) {
        lines.push(
          `⚠️ Khuôn mặt mục tiêu quá nhỏ hoặc mờ (${Math.round(fw)}×${Math.round(fh)}px, độ rõ ${Math.round(chosenFace.score * 100)}%). Hãy dùng ảnh rõ nét hơn nhé.`,
        );
        return;
      }

      const regResult = deps.faceStore.registerTemplate({
        userId: targetUserId,
        username: targetUsername,
        displayName: targetDisplayName,
        embedding: chosenFace.embedding,
        registeredById: execCtx.userId,
        registeredByName: execCtx.displayName,
        allowOwnerOverrideCollision: false,
      });

      if (regResult.status === "collision_blocked" && regResult.collidingMember) {
        const cm = regResult.collidingMember;
        const cmTag = cm.username ? `@${cm.username}` : cm.displayName;
        lines.push(
          `🚫 Chặn đăng ký: Khuôn mặt này khớp cos ${cm.similarity.toFixed(2)} với hồ sơ đã tồn tại của ${cmTag}!`,
        );
        return;
      }

      if (regResult.status === "duplicate_angle") {
        const targetTag = targetUsername ? `@${targetUsername}` : targetDisplayName;
        lines.push(
          `ℹ️ Góc mặt này của ${targetTag} trùng với mẫu đã lưu (cos ${(regResult.duplicateSimilarity ?? 0.95).toFixed(2)}), giữ nguyên ${regResult.totalSamplesForUser}/5 góc mặt. Gửi góc chụp khác (đời thực, ánh sáng khác) để tăng độ nhạy nhé!`,
        );
        return;
      }

      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:register_face",
        target: `user:${targetUserId}`,
        status: "allowed",
        detail: `samples=${regResult.totalSamplesForUser} faceIndex=${action.faceIndex ?? 1}`,
      });

      const targetTag = targetUsername ? `@${targetUsername}` : targetDisplayName;
      lines.push(
        `🪪 Đã lưu mẫu sinh trắc học thật (vector 512d cục bộ) cho ${targetTag} (${targetDisplayName}) — hiện có ${regResult.totalSamplesForUser}/5 góc mặt.`,
      );
      return;
    }

    case "annotate_faces": {
      if (!deps.faceIdEngine) {
        lines.push("⚠️ Engine nhận diện khuôn mặt cục bộ chưa được kích hoạt.");
        return;
      }
      const srcImg = await deps.sandbox.resolveReadableImage(action.source);
      const detected =
        execCtx.cachedImagePath === action.source && execCtx.cachedDetectedFaces
          ? execCtx.cachedDetectedFaces
          : await deps.faceIdEngine.extractFaces(srcImg.absolutePath);
      if (detected.length === 0) {
        lines.push("🔎 Không tìm thấy khuôn mặt nào trong ảnh để khoanh vùng.");
        return;
      }
      const slots = deps.faceStore
        ? deps.faceStore.analyzeDetectedFaces(detected, {
            includeBorderline: true,
            includeCandidate: true,
          })
        : [...detected]
            .sort((a, b) => a.bbox.x1 - b.bbox.x1)
            .map((f, idx, arr) => ({
              index: idx + 1,
              positionLabel: (arr.length === 1
                ? "chính giữa"
                : idx === 0
                  ? "bên trái"
                  : idx === arr.length - 1
                    ? "bên phải"
                    : "ở giữa") as "bên trái" | "ở giữa" | "bên phải" | "chính giữa",
              bbox: f.bbox,
              match: null,
            }));

      const annotated = await annotateFaceSlotsToSandbox(deps.sandbox, srcImg.absolutePath, slots);
      const matchedTags = slots
        .filter((s) => s.match !== null)
        .map((s) => `#${s.index} ${s.match!.displayName} (${calibrateFaceConfidencePct(s.match!.similarity)}%)`);
      const defaultCap =
        matchedTags.length > 0
          ? `🪪 Khoanh vùng ${annotated.totalFaces} khuôn mặt — khớp: ${matchedTags.join(", ")}`
          : `🪪 Đã khoanh vùng & đánh số ${annotated.totalFaces} khuôn mặt (trái → phải)`;
      const finalCap = action.caption?.trim() || defaultCap;

      if (execCtx.isGroupChat) {
        await deps.publisher.publishPhoto(execCtx.api, {
          targetChatId: execCtx.chatId,
          botId: execCtx.botId,
          source: annotated.relativePath,
          caption: finalCap,
          allowInternalDotBot: false,
        });
      } else {
        await execCtx.api.sendPhoto(execCtx.chatId, new InputFile(annotated.absolutePath), {
          caption: finalCap.slice(0, 1024),
        });
      }

      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:annotate_faces",
        target: `${action.source} -> ${annotated.relativePath}`,
        status: "allowed",
        detail: `faces=${annotated.totalFaces} matched=${annotated.matchedCount}`,
      });
      return;
    }
  }
}
