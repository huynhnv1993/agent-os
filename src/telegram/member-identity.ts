import { Api, utils, type TelegramClient } from "telegram";
import type { MemberIdentity, MemberIdentityScope } from "../admin/member-identity.js";

/** Read account-visible Telegram metadata from exact sender evidence, without AI analysis. */
export async function readTelegramMemberIdentity(client: TelegramClient, userId: number,
  scope: MemberIdentityScope, signal: AbortSignal): Promise<MemberIdentity | null> {
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(scope.chatId) || scope.chatId >= 0) return null;
  signal.throwIfAborted();
  const account = await client.getMe();
  if (!(account instanceof Api.User) || (scope.account !== "bot" && account.id.toString() !== scope.account)) return null;
  signal.throwIfAborted();
  let user;
  if (scope.messageId !== undefined) {
    if (!Number.isSafeInteger(scope.messageId) || scope.messageId <= 0) return null;
    const messages = await client.getMessages(scope.chatId, { ids: [scope.messageId] });
    signal.throwIfAborted();
    const message = messages[0];
    if (!(message instanceof Api.Message) || message.id !== scope.messageId || message.noforwards
      || Number(utils.getPeerId(message.peerId)) !== scope.chatId
      || !(message.fromId instanceof Api.PeerUser) || message.fromId.userId.toString() !== String(userId)) return null;
    user = await message.getSender();
  } else user = await client.getEntity(userId);
  signal.throwIfAborted();
  if (!(user instanceof Api.User) || user.id.toString() !== String(userId)) return null;
  if (user.deleted) return { userId, displayName: "Tài khoản đã xóa", username: null, deleted: true };
  const clean = (value: unknown) => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 128) : "";
  const username = clean(user.username) || null;
  const name = [clean(user.firstName), clean(user.lastName)].filter(Boolean).join(" ");
  return name || username ? { userId, displayName: name || `@${username}`, username } : null;
}
