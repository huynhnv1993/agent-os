import { DeliveryReceiptStore } from "../../storage/delivery-receipts.js";
import type { MessageEntity } from "grammy/types";
import type { AiAction } from "../../ai/action-schema.js";
import { createMessageDeliveryState, MAX_TEXT_DELIVERIES_PER_TURN } from "../../ai/message-delivery.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "./types.js";

export async function handleMessageAction(action: Extract<AiAction, { type: "get_group_members" | "send_messages" }>,
  ctx: ActionExecutionContext, deps: ActionHandlerDeps, state: ActionMutableState): Promise<void> {
  if (!ctx.isGroupChat || !deps.memberRoster) throw new Error("Công cụ cần nhóm hiện tại và danh sách thành viên đã biết.");
  const members = (await deps.memberRoster.getMembers(ctx.chatId)).filter(member => member.userId !== ctx.botId);
  if (action.type === "get_group_members") {
    const page = members.slice(action.offset, action.offset + action.limit);
    state.observations.push({ tool: action.type, status: "success", availableActions: ["send_messages"], output: JSON.stringify({
      members: page, nextOffset: action.offset + page.length < members.length ? action.offset + page.length : null,
      coverage: "Observed members of this group only; may omit silent members or include departed members. Membership rechecked before sending.",
    }) });
    return;
  }
  // This handler also fails closed when invoked outside the normal AI pipeline.
  if (!ctx.authorizedActions?.includes(action)) throw new Error("Chưa xác nhận yêu cầu gửi các tin riêng này.");
  const delivery = ctx.messageDelivery ??= createMessageDeliveryState();
  if (delivery.stopped) throw new Error("Đã dừng gửi trong lượt này vì kết quả gửi trước chưa chắc chắn. Không tự gửi lại.");
  const byId = new Map(members.map(member => [member.userId, member]));
  const targets = [...new Set(action.messages.flatMap(message => message.mentionUserIds))];
  // Validate the whole batch before the first send to avoid partial delivery for an invalid recipient.
  for (const userId of targets) {
    if (!byId.has(userId)) throw new Error("Có người nhận không thuộc danh sách của nhóm hiện tại. Cần get_group_members trước.");
    const member = await ctx.api.getChatMember(ctx.chatId, userId);
    if (!["creator", "administrator", "member"].includes(member.status)
      && !(member.status === "restricted" && "is_member" in member && member.is_member === true)) {
      throw new Error("Người nhận không còn là thành viên đang hoạt động trong nhóm.");
    }
  }
  const receipts = new DeliveryReceiptStore(deps.sandbox);
  const outcomes: Array<{ index: number; status: string; messageId?: number; reason?: string }> = [];
  for (const [index, message] of action.messages.entries()) {
    let text = "";
    const entities: MessageEntity[] = [];
    for (const id of [...new Set(message.mentionUserIds)]) {
      const member = byId.get(id)!;
      const label = (member.username ? `@${member.username}` : member.displayName).slice(0, 100);
      if (text) text += " ";
      entities.push({ type: "text_mention", offset: text.length, length: label.length,
        user: { id, is_bot: false, first_name: member.displayName.slice(0, 64) || String(id) } });
      text += label;
    }
    text += `${text ? "\n" : ""}${message.text}`;
    const key = JSON.stringify([message.text, [...new Set(message.mentionUserIds)].sort((a, b) => a - b)]);
    if (delivery.attemptedKeys.has(key)) { outcomes.push({ index, status: "already_attempted" }); continue; }
    if (delivery.attemptedKeys.size >= MAX_TEXT_DELIVERIES_PER_TURN || (ctx.deadlineMs !== undefined && Date.now() >= ctx.deadlineMs)) {
      outcomes.push({ index, status: "not_attempted", reason: "turn_budget" }); break;
    }
    delivery.attemptedKeys.add(key);
    const reservation = await receipts.reserve(ctx, "send_text", key, { recipientIds: message.mentionUserIds });
    if (!reservation) {
      delivery.stopped = true;
      outcomes.push({ index, status: "already_attempted", reason: "durable_receipt_requires_reconciliation" }); break;
    }
    try {
      const messageId = await deps.publisher.publishText(ctx.api, { targetChatId: ctx.chatId, botId: ctx.botId, text, entities, topicId: ctx.topicId });
      await receipts.finish(reservation, "delivered", [messageId]);
      delivery.delivered.push({ messageId, text });
      outcomes.push({ index, status: "delivered", messageId });
      try { ctx.onTextPublished?.(text, messageId); } catch { /* Delivery is already confirmed; do not retry it. */ }
    } catch (error) {
      delivery.stopped = true;
      await receipts.finish(reservation, "unknown", []).catch(() => undefined);
      outcomes.push({ index, status: "failed_or_unknown", reason: error instanceof Error ? error.message : String(error) });
      break;
    }
  }
  const delivered = outcomes.filter(item => item.status === "delivered").length;
  const complete = delivered === action.messages.length;
  const output = JSON.stringify({ requested: action.messages.length, delivered, complete, outcomes,
    notAttempted: action.messages.length - outcomes.filter(item => item.status !== "not_attempted").length,
    guidance: "Do not repeat delivered texts or retry uncertain sends. Explain partial results without claiming completion." });
  state.observations.push({ tool: action.type, status: complete ? "success" : delivered ? "partial" : "failed", output });
  await deps.audit.log({ chatId: ctx.chatId, userId: ctx.userId, role: ctx.role, action: "ai:send_messages",
    status: complete ? "allowed" : "error", detail: output }).catch(() => undefined);
}
