import { Api, utils, type TelegramClient } from "telegram";
import type { MemberAvatarScope } from "../admin/member-avatar.js";
import { ArchiveMemberReader } from "../admin/archive-members.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { AccountArchiveStore } from "../storage/account-archive-store.js";

/** Read a Telegram profile photo, never recognize a person from image content. */
export async function readTelegramMemberAvatar(client: TelegramClient, userId: number,
  scope: MemberAvatarScope, signal: AbortSignal, approvedArchive?: SandboxFs): Promise<Buffer | null> {
  if (!Number.isSafeInteger(userId) || userId <= 0 || !Number.isSafeInteger(scope.chatId) || scope.chatId >= 0) return null;
  signal.throwIfAborted();
  const account = await client.getMe();
  if (!(account instanceof Api.User) || (scope.account !== "bot" && account.id.toString() !== scope.account)) return null;
  signal.throwIfAborted();
  // A cold GramJS session may have no entity for the numeric ID. Use only a message
  // locator from this account and group, then recheck the live sender below.
  let messageId = scope.messageId;
  if (messageId === undefined && approvedArchive) {
    const id = account.id.toString();
    const base = new AccountArchiveStore(approvedArchive, id, 0).group(scope.chatId);
    const evidence = await new ArchiveMemberReader(approvedArchive).scan(
      { account: id, chatId: scope.chatId, base }, { remaining: 384 });
    signal.throwIfAborted();
    if (evidence.group?.protected) return null;
    messageId = evidence.members.get(userId)?.messageId;
  }
  let user;
  if (messageId !== undefined) {
    if (!Number.isSafeInteger(messageId) || messageId <= 0) return null;
    const messages = await client.getMessages(scope.chatId, { ids: [messageId] });
    signal.throwIfAborted();
    const message = messages[0];
    if (!(message instanceof Api.Message) || message.id !== messageId || message.noforwards
      || Number(utils.getPeerId(message.peerId)) !== scope.chatId
      || !(message.fromId instanceof Api.PeerUser) || message.fromId.userId.toString() !== String(userId)) return null;
    user = await message.getSender();
  } else user = await client.getEntity(userId);
  signal.throwIfAborted();
  if (!(user instanceof Api.User) || user.deleted || user.id.toString() !== String(userId)
    || !(user.photo instanceof Api.UserProfilePhoto)) return null;
  const location = new Api.InputPeerPhotoFileLocation({ peer: utils.getInputPeer(user), photoId: user.photo.photoId, big: false });
  const body = await client.downloadFile(location, { dcId: user.photo.dcId, partSizeKb: 64,
    progressCallback: (received: unknown) => {
      signal.throwIfAborted();
      if (Number(received) > 512 * 1024) throw new Error("AVATAR_LIMIT");
    },
  });
  signal.throwIfAborted();
  return Buffer.isBuffer(body) && body.length > 0 && body.length <= 512 * 1024 ? body : null;
}
