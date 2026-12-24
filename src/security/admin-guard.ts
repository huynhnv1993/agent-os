import fs from "node:fs";
import path from "node:path";

export interface ChatMemberLike {
  status: string;
  can_post_messages?: boolean;
  can_send_photos?: boolean;
  can_send_videos?: boolean;
  can_send_documents?: boolean;
}

export interface TelegramMembershipApi {
  getChatMember(chatId: number | string, userId: number): Promise<ChatMemberLike>;
}

export type CallerRole = "owner" | "admin" | "member" | "denied";

export interface BotPublishPermission {
  allowed: boolean;
  reason?: string;
}

interface CacheEntry {
  member: ChatMemberLike;
  expiresAt: number;
}

export interface AdminGuardOptions {
  ownerIds: Set<number>;
  allowedGroupIds: Set<number>;
  disabledGroupIds?: ReadonlySet<number> | undefined;
  cacheTtlMs: number;
  memberCooldownMs: number;
  requireBotAdminToPublish?: boolean | undefined;
}

const ADMIN_STATUSES = new Set(["creator", "administrator"]);
const ACTIVE_MEMBER_STATUSES = new Set(["creator", "administrator", "member", "restricted"]);

export class AdminGuard {
  private readonly ownerIds: Set<number>;
  private readonly allowedGroupIds: Set<number>;
  private readonly disabledGroupIds: Set<number>;
  private readonly cacheTtlMs: number;
  private readonly memberCooldownMs: number;
  private readonly requireBotAdminToPublish: boolean;
  private readonly memberCache = new Map<string, CacheEntry>();
  private readonly memberLastActionAt = new Map<string, number>();

  constructor(options: AdminGuardOptions) {
    this.ownerIds = options.ownerIds;
    this.allowedGroupIds = options.allowedGroupIds;
    this.disabledGroupIds = new Set(options.disabledGroupIds ?? []);
    this.cacheTtlMs = options.cacheTtlMs;
    this.memberCooldownMs = options.memberCooldownMs;
    this.requireBotAdminToPublish = options.requireBotAdminToPublish ?? true;
  }

  public isOwner(userId: number): boolean {
    return this.ownerIds.has(userId);
  }

  public isGroupDisabled(chatId: number): boolean {
    return this.disabledGroupIds.has(chatId);
  }

  public setGroupDisabled(chatId: number, disabled: boolean): void {
    if (disabled) {
      this.disabledGroupIds.add(chatId);
    } else {
      this.disabledGroupIds.delete(chatId);
    }
  }

  public isGroupAllowed(chatId: number): boolean {
    if (this.disabledGroupIds.has(chatId)) return false;
    if (this.isDisabledInFile(chatId)) return false;
    if (this.allowedGroupIds.size === 0) {
      return true;
    }
    return this.allowedGroupIds.has(chatId);
  }

  private disabledFileMtimeMs = -1;
  private disabledFileSet = new Set<number>();
  private isDisabledInFile(chatId: number): boolean {
    try {
      const root = process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
      const file = path.join(root, ".bot", "disabled-groups.json");
      const stat = fs.statSync(file);
      if (stat.mtimeMs !== this.disabledFileMtimeMs) {
        const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
        this.disabledFileSet = new Set(Array.isArray(raw) ? raw.map(Number).filter(Number.isFinite) : []);
        this.disabledFileMtimeMs = stat.mtimeMs;
      }
      return this.disabledFileSet.has(chatId);
    } catch {
      return false;
    }
  }

  private async getChatMemberCached(
    api: TelegramMembershipApi,
    chatId: number | string,
    userId: number,
  ): Promise<ChatMemberLike | null> {
    const key = `${chatId}:${userId}`;
    const now = Date.now();
    const cached = this.memberCache.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.member;
    }

    try {
      const member = await api.getChatMember(chatId, userId);
      this.memberCache.set(key, {
        member,
        expiresAt: now + this.cacheTtlMs,
      });
      return member;
    } catch {
      // Fail-closed on Telegram API lookup failure
      return null;
    }
  }

  public clearCache(): void {
    this.memberCache.clear();
  }

  public async isUserGroupAdmin(
    api: TelegramMembershipApi,
    chatId: number | string,
    userId: number,
  ): Promise<boolean> {
    const member = await this.getChatMemberCached(api, chatId, userId);
    if (!member) {
      return false;
    }
    return ADMIN_STATUSES.has(member.status);
  }

  public async resolveCallerRole(
    api: TelegramMembershipApi,
    chatType: string,
    chatId: number,
    userId: number,
  ): Promise<CallerRole> {
    if (chatType === "private") {
      return this.isOwner(userId) ? "owner" : "denied";
    }

    if (chatType === "group" || chatType === "supergroup") {
      if (!this.isGroupAllowed(chatId)) {
        return "denied";
      }
      if (this.isOwner(userId)) {
        return "owner";
      }
      const isAdmin = await this.isUserGroupAdmin(api, chatId, userId);
      return isAdmin ? "admin" : "member";
    }

    return "denied";
  }

  public async verifyBotCanPublish(
    api: TelegramMembershipApi,
    chatId: number | string,
    botId: number,
    kind: "text" | "link" | "photo" | "video" | "file",
  ): Promise<BotPublishPermission> {
    const member = await this.getChatMemberCached(api, chatId, botId);
    if (!member) {
      return {
        allowed: false,
        reason: "Không thể xác minh quyền Admin của bot trong nhóm mục tiêu (có thể bot chưa vào nhóm hoặc bị hạn chế).",
      };
    }

    if (this.requireBotAdminToPublish) {
      if (!ADMIN_STATUSES.has(member.status)) {
        return {
          allowed: false,
          reason: `Bot hiện chưa có quyền Admin trong nhóm này (trạng thái hiện tại: "${member.status}"). Vui lòng cấp quyền Admin cho bot trước khi đăng ảnh/video/file/link.`,
        };
      }
    } else if (!ACTIVE_MEMBER_STATUSES.has(member.status)) {
      return {
        allowed: false,
        reason: `Bot không còn trong nhóm này (trạng thái hiện tại: "${member.status}").`,
      };
    }

    if (member.can_post_messages === false) {
      return {
        allowed: false,
        reason: "Bot là Admin nhưng bị tắt quyền đăng bài (can_post_messages = false).",
      };
    }

    if (kind === "photo" && member.can_send_photos === false) {
      return {
        allowed: false,
        reason: "Bot bị tắt quyền gửi ảnh trong nhóm này (can_send_photos = false).",
      };
    }

    if (kind === "video" && member.can_send_videos === false) {
      return {
        allowed: false,
        reason: "Bot bị tắt quyền gửi video trong nhóm này (can_send_videos = false).",
      };
    }

    if (kind === "file" && member.can_send_documents === false) {
      return {
        allowed: false,
        reason: "Bot bị tắt quyền gửi file trong nhóm này (can_send_documents = false).",
      };
    }

    return { allowed: true };
  }

  /**
   * Checks and consumes cooldown for regular group members to prevent CLI spam.
   * Returns remaining milliseconds if cooling down, or 0 if allowed.
   */
  public checkMemberCooldown(chatId: number, userId: number, now = Date.now()): number {
    if (this.memberCooldownMs <= 0) {
      return 0;
    }
    const key = `${chatId}:${userId}`;
    const last = this.memberLastActionAt.get(key);
    if (last !== undefined) {
      const elapsed = now - last;
      if (elapsed < this.memberCooldownMs) {
        return this.memberCooldownMs - elapsed;
      }
    }
    this.memberLastActionAt.set(key, now);
    return 0;
  }
}
