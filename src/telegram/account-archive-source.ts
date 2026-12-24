import { Api, utils, type TelegramClient } from "telegram";
import { NewMessage, type NewMessageEvent } from "telegram/events/index.js";
import { EditedMessage } from "telegram/events/EditedMessage.js";
import { DeletedMessage, type DeletedMessageEvent } from "telegram/events/DeletedMessage.js";
import type { ArchiveEvent, ArchiveGroup, ArchiveMedia, ArchiveMessage, ArchiveSource } from "../storage/account-archive-types.js";
import { mtprotoReplyMetadata, peerToBotApiChatId } from "./mtproto-observer.js";

export function archiveMessage(message: Api.Message, group: ArchiveGroup): ArchiveMessage {
  let media: ArchiveMedia | undefined;
  const document = message.document;
  const photo = message.photo;
  const protectedContent = group.protected || Boolean(message.noforwards);
  if (document instanceof Api.Document) {
    let kind = "document";
    let fileName = `document-${message.id}`;
    for (const attr of document.attributes) {
      if (attr instanceof Api.DocumentAttributeFilename) fileName = attr.fileName;
      if (attr instanceof Api.DocumentAttributeVideo) kind = "video";
      if (attr instanceof Api.DocumentAttributeAudio) kind = attr.voice ? "voice" : "audio";
    }
    if (document.attributes.some(a => a instanceof Api.DocumentAttributeAnimated)) kind = "gif";
    if (document.attributes.some(a => a instanceof Api.DocumentAttributeSticker)) kind = "sticker";
    media = {
      key: `document:${document.id}`, kind, fileName, mimeType: document.mimeType,
      sizeBytes: Number(document.size.toString()), downloadable: true, protected: protectedContent,
    };
  } else if (photo instanceof Api.Photo && message.media instanceof Api.MessageMediaPhoto) {
    const info = photo.sizes.length ? utils.getFileInfo(message.media) : undefined;
    media = {
      key: `photo:${photo.id}`, kind: "photo", fileName: `photo-${message.id}.jpg`, mimeType: "image/jpeg",
      ...(info?.size && Number(info.size.toString()) > 0 ? { sizeBytes: Number(info.size.toString()) } : {}),
      downloadable: Boolean(info), protected: protectedContent,
    };
  } else if (message.media && !(message.media instanceof Api.MessageMediaEmpty)) {
    media = {
      key: `${message.media.className}:${message.id}`, kind: message.media.className,
      fileName: "", downloadable: false, protected: protectedContent,
    };
  }
  // TL toJSON contains protocol fields only; never serialize client/session internals.
  const protocol = message as Api.Message & { toJSON(): unknown };
  const raw: unknown = JSON.parse(JSON.stringify(protocol.toJSON(), (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value));
  const sender = message.fromId;
  return {
    chatId: group.chatId, messageId: message.id, text: message.message ?? "",
    date: new Date(message.date * 1000).toISOString(), outgoing: Boolean(message.out),
    ...(message.editDate ? { editedAt: new Date(message.editDate * 1000).toISOString() } : {}),
    ...(sender ? { senderId: utils.getPeerId(sender).toString() } : {}),
    ...mtprotoReplyMetadata(message), ...(media ? { media } : {}), raw,
  };
}

/** Read-only adapter sharing the observer connection; no Bot API membership dependency. */
export class TelegramAccountArchiveSource implements ArchiveSource {
  private joined = new Map<number, ArchiveGroup>();
  constructor(private readonly client: TelegramClient, private readonly allowed: (id: number) => boolean) {}

  public async accountId(): Promise<string> {
    const me = await this.client.getMe();
    if (!(me instanceof Api.User) || me.bot) throw new Error("ARCHIVE_USER_ACCOUNT_REQUIRED");
    return me.id.toString();
  }

  public async groups(): Promise<ArchiveGroup[]> {
    const found = new Map<number, ArchiveGroup>();
    for await (const dialog of this.client.iterDialogs({})) {
      const entity = dialog.entity;
      const joinedGroup = entity instanceof Api.Chat ? !entity.left && !entity.deactivated
        : entity instanceof Api.Channel && entity.megagroup && !entity.left;
      if (!joinedGroup || !dialog.isGroup || !dialog.id) continue;
      const chatId = Number(dialog.id.toString());
      if (!Number.isSafeInteger(chatId) || chatId >= 0 || !this.allowed(chatId)) continue;
      found.set(chatId, {
        chatId, title: dialog.title ?? "", protected: Boolean(entity && "noforwards" in entity && entity.noforwards),
      });
    }
    this.joined = found;
    return [...found.values()].sort((a, b) => a.chatId - b.chatId);
  }

  private group(chatId: number): ArchiveGroup {
    const group = this.joined.get(chatId);
    if (!group || !this.allowed(chatId)) throw new Error("ARCHIVE_GROUP_DENIED");
    return group;
  }

  public async history(chatId: number, options: { offsetId: number; minId: number; limit: number }): Promise<ArchiveMessage[]> {
    const group = this.group(chatId);
    // Both bounds are exclusive. GramJS 2.26 leaves its request unset for this
    // empty interval, then throws instead of finishing the iterator.
    if (options.offsetId > 0 && options.minId > 0 && options.offsetId <= options.minId + 1) return [];
    const messages = await this.client.getMessages(chatId, options);
    this.group(chatId);
    return messages.filter(m => m.id > 0 && !(m instanceof Api.MessageEmpty))
      .map(message => archiveMessage(message, group));
  }

  public async *media(chatId: number, messageId: number, key: string, signal: AbortSignal): AsyncIterable<Buffer> {
    const group = this.group(chatId);
    signal.throwIfAborted();
    const messages = await this.client.getMessages(chatId, { ids: [messageId] });
    this.group(chatId);
    const message = messages[0];
    if (!message?.media) throw new Error("ARCHIVE_MEDIA_UNAVAILABLE");
    const descriptor = archiveMessage(message, group).media;
    if (descriptor?.key !== key) throw new Error("ARCHIVE_MEDIA_CHANGED");
    if (descriptor.protected || !descriptor.downloadable) throw new Error("ARCHIVE_MEDIA_PROTECTED");
    const chunks = this.client.iterDownload({ file: message.media, requestSize: 256 * 1024, msgData: [chatId, messageId] });
    try {
      for await (const chunk of chunks) {
        this.group(chatId);
        signal.throwIfAborted();
        yield chunk;
      }
    } finally { await chunks.close(); }
  }

  public subscribe(handler: (event: ArchiveEvent) => void): () => void {
    const onMessage = (event: NewMessageEvent): void => {
      const chatId = peerToBotApiChatId(event.message.peerId);
      const group = chatId === null ? undefined : this.joined.get(chatId);
      if (group && this.allowed(group.chatId)) {
        try { handler({ kind: "message", message: archiveMessage(event.message, group) }); }
        catch { handler({ kind: "source-error" }); }
      }
    };
    const onDelete = (event: DeletedMessageEvent): void => {
      const chatId = event.peer instanceof Api.PeerChannel || event.peer instanceof Api.PeerChat
        ? peerToBotApiChatId(event.peer) : null;
      if (chatId === null) { handler({ kind: "unscoped-delete" }); return; }
      if (this.joined.has(chatId) && this.allowed(chatId)) handler({ kind: "delete", chatId, messageIds: event.deletedIds });
    };
    const newMessages = new NewMessage({}); // Includes the user's own outgoing messages.
    const edits = new EditedMessage({});
    const deletes = new DeletedMessage({});
    this.client.addEventHandler(onMessage, newMessages);
    this.client.addEventHandler(onMessage, edits);
    this.client.addEventHandler(onDelete, deletes);
    return () => {
      this.client.removeEventHandler(onMessage, newMessages);
      this.client.removeEventHandler(onMessage, edits);
      this.client.removeEventHandler(onDelete, deletes);
    };
  }
}
