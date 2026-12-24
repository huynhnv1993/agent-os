import type { Context } from "grammy";
import { photoMatches, telegramPhotoRequest, type PhotoMember } from "../shared/member-photo.js";
import { DeliveryReceiptStore } from "../storage/delivery-receipts.js";
import type { AiQueryPipelineDeps } from "./ai-query-pipeline.js";
import { GroupPublisher } from "./publisher.js";

type Result = { messageId: number; caption: string } | { notice: string; checked?: boolean } | { promptId: number };
type PhotoDeps = Pick<AiQueryPipelineDeps, "avatarConsent" | "store" | "memoryDb" | "memberRoster" | "adminGuard" | "sandbox" | "config">;
const clarify = "Anh ghi rõ @username hoặc trả lời tin nhắn của người đó để em tra đúng người nhé.";
const unavailable = "Em chưa xác minh được thành viên này trong nhóm. " + clarify;

// Only explicit requests enter this path. Account access is deferred to the member's confirmation.
export async function groupMemberPhoto(ctx: Context, prompt: string, deps: PhotoDeps, wakeNames?: string[]): Promise<Result | null> {
  const chat = ctx.chat, from = ctx.from, msg = ctx.msg;
  if (!chat || chat.id >= 0 || !from || from.is_bot || !msg?.text || msg.sender_chat || msg.forward_origin || prompt.length > 220) return null;
  const { config, store, adminGuard, memberRoster, memoryDb, sandbox } = deps;
  const names = wakeNames ?? [config.botWakeName, ...await store.getGroupAliases(chat.id), ...await store.getMemberAliases(from.id)];
  const request = telegramPhotoRequest(prompt, names);
  if (!request) return null;
  if (!adminGuard.isGroupAllowed(chat.id) || await store.getGroupMuteState(chat.id)) return { notice: "" };
  const { target } = request;
  const reply = msg.reply_to_message;
  const self = target === "toi" || (target === "minh" && /(?:của|cua)\s+mình(?:[.!?,\s]|$)/i.test(prompt));
  const byReply = !target;
  let id: number;
  if (self) id = from.id;
  else if (byReply) {
    if (!reply?.from || reply.from.is_bot || reply.sender_chat || reply.chat?.id !== chat.id) return { notice: clarify };
    id = reply.from.id;
  } else {
    const roster: PhotoMember[] = await memberRoster.getMembers(chat.id);
    const candidates = new Map(roster.map(m => [m.userId, m]));
    for (const { userId, speaker } of memoryDb.listRecordedSpeakers(chat.id)) {
      if (!candidates.has(userId)) candidates.set(userId, { userId, displayName: speaker, username: speaker.startsWith("@") ? speaker.slice(1) : null });
    }
    for (const user of [from, reply?.chat?.id === chat.id && !reply.sender_chat ? reply.from : undefined]) {
      if (user && !user.is_bot) candidates.set(user.id, { userId:user.id, displayName:[user.first_name,user.last_name].filter(Boolean).join(" "), username:user.username });
    }
    const excluded = memoryDb.listOptedOutUserIds(chat.id);
    const matches = [...candidates.values()].filter(m => !excluded.has(m.userId) && photoMatches(target,m));
    if (matches.length !== 1) return { notice: matches.length ? "Có nhiều người trùng tên. " + clarify : unavailable };
    id = matches[0]!.userId;
  }
  if (memoryDb.listOptedOutUserIds(chat.id).has(id)) return { notice: unavailable };
  if (!request.availabilityOnly) {
    const permission = await adminGuard.verifyBotCanPublish(ctx.api, chat.id, ctx.me.id, "photo");
    if (!permission.allowed) return { notice: "Bot chưa có quyền gửi ảnh trong nhóm này." };
  }
  // grammY's Node declarations refer to the older abort-controller event types.
  const deadline = AbortSignal.timeout(15000) as unknown as Parameters<typeof ctx.api.getChatMember>[2];
  const current = await ctx.api.getChatMember(chat.id, id, deadline).catch(() => null);
  if (!current) return { notice: "Em chưa kiểm tra được thành viên trên Telegram. Anh thử lại sau nhé." };
  if (!current.user || current.user.id !== id || current.user.is_bot || current.status === "left" || current.status === "kicked"
    || (current.status === "restricted" && !current.is_member)) return { notice: unavailable };
  const username = current.user.username;
  const displayName = [current.user.first_name,current.user.last_name].filter(Boolean).join(" ");
  if (!byReply && !self && !photoMatches(target,{userId:id,username,displayName})) {
    return { notice: unavailable };
  }
  const photos = await ctx.api.getUserProfilePhotos(id, { limit: 1 }, deadline).catch(() => null);
  if (!adminGuard.isGroupAllowed(chat.id) || await store.getGroupMuteState(chat.id)) return { notice: "" };
  if (memoryDb.listOptedOutUserIds(chat.id).has(id)) return { notice: unavailable };
  if (!photos) return { notice: "Telegram tạm thời chưa trả được ảnh đại diện. Anh thử lại sau nhé." };
  const photo = photos.photos[0]?.at(-1);
  if (request.availabilityOnly) {
    const label = displayName.replace(/[\r\n@]/g, " ").trim().slice(0, 100) || "thành viên này";
    return { checked: true, notice: photo?.file_id
      ? "Dạ, em xem được ảnh đại diện Telegram của " + label + ". Anh có thể trả lời tin của người đó bằng “cho xem avatar” để em gửi ảnh ạ."
      : "Em chưa xem được ảnh đại diện của " + label + " trên Telegram. Có thể ảnh đang được giới hạn quyền xem." };
  }
  if (!photo?.file_id) {
    if (deps.avatarConsent) {
      const source = reply?.chat?.id === chat.id && reply.from?.id === id && !reply.sender_chat ? reply : undefined;
      if (source?.has_protected_content) return { notice: "Không thể dùng tin nhắn được bảo vệ để tra ảnh." };
      return deps.avatarConsent.request(ctx, id, username, displayName, source?.message_id);
    }
    return { notice: "Bot không xem được avatar của thành viên này trên Telegram." };
  }
  const topicId = msg.message_thread_id;
  const receipts = new DeliveryReceiptStore(sandbox);
  const reservation = await receipts.reserve({ chatId:chat.id, topicId, userId:from.id, messageId:msg.message_id },
    "member_avatar", "current", { memberId:id });
  if (!reservation) return { notice: "" };
  const caption = "Ảnh đại diện Telegram của " + (username ? "@"+username : displayName.replace(/[\r\n]/g," ").slice(0,128))
    + (request.face ? ". Đây là avatar, chưa xác nhận người trong ảnh." : ".");
  let receipt: number | undefined;
  try {
    await new GroupPublisher(sandbox,adminGuard).publishPhoto(ctx.api, { targetChatId:chat.id, botId:ctx.me.id,
      telegramFileId:photo.file_id, caption, topicId, replyTo:msg.message_id, onReceipt: value => { receipt=value; } });
    if (!receipt) throw new Error("Missing avatar receipt");
    await receipts.finish(reservation,"delivered",[receipt]);
    return { messageId:receipt, caption };
  } catch {
    await receipts.finish(reservation,"unknown",[]).catch(()=>undefined);
    throw new Error("Không xác minh được biên nhận gửi avatar. Không tự gửi lại.");
  }
}
