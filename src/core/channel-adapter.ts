import type { ChannelPlatform, TenantKey } from "./tenant-paths.js";

export interface InboundAttachment {
  kind: "photo" | "video" | "audio" | "voice" | "document" | "sticker";
  fileId?: string | undefined;
  localPath?: string | undefined;
  mimeType?: string | undefined;
  fileName?: string | undefined;
}

export interface InboundMessage {
  tenant: TenantKey;
  messageId: string;
  chatId: string;
  isGroup: boolean;
  senderId: string;
  senderUsername?: string | undefined;
  senderDisplayName: string;
  text: string;
  replyToMessageId?: string | undefined;
  attachments: InboundAttachment[];
  timestampIso: string;
}

export type OutboundAction =
  | { type: "reply"; chatId: string; replyToMessageId?: string | undefined; text: string }
  | { type: "react"; chatId: string; messageId: string; emoji: string }
  | { type: "typing"; chatId: string }
  | {
      type: "send_media";
      chatId: string;
      replyToMessageId?: string | undefined;
      filePath: string;
      caption?: string | undefined;
    }
  | { type: "edit"; chatId: string; messageId: string; text: string };

export interface ChannelAdapter {
  readonly tenant: TenantKey;
  readonly platform: ChannelPlatform;
  start(): Promise<void>;
  stop(): Promise<void>;
  send(action: OutboundAction): Promise<{ delivered: boolean; externalMessageId?: string | undefined }>;
  onMessage(handler: (msg: InboundMessage) => Promise<void>): void;
}

export class ChannelRegistry {
  private readonly adapters = new Map<string, ChannelAdapter>();

  private keyOf(tenant: TenantKey): string {
    return `${tenant.platform}:${tenant.accountId}`;
  }

  public register(adapter: ChannelAdapter): void {
    const key = this.keyOf(adapter.tenant);
    if (this.adapters.has(key)) {
      throw new Error(`Channel adapter already registered for ${key}`);
    }
    this.adapters.set(key, adapter);
  }

  public get(tenant: TenantKey): ChannelAdapter | undefined {
    return this.adapters.get(this.keyOf(tenant));
  }

  public list(): ChannelAdapter[] {
    return [...this.adapters.values()];
  }

  public async startAll(): Promise<void> {
    await Promise.all(this.list().map((a) => a.start()));
  }

  public async stopAll(): Promise<void> {
    await Promise.all(this.list().map((a) => a.stop()));
  }
}
