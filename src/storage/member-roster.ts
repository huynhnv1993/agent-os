import type { SandboxFs } from "../security/sandbox-fs.js";

export interface GroupMemberRecord {
  userId: number;
  username?: string | undefined;
  displayName: string;
  isAdmin?: boolean | undefined;
  lastSeenAt: string;
}

interface GroupRosterFile {
  chatId: number;
  members: GroupMemberRecord[];
  updatedAt: string;
}

export interface ChatAdministratorsApi {
  getChatAdministrators(chatId: number | string): Promise<
    Array<{
      user: {
        id: number;
        is_bot?: boolean;
        username?: string;
        first_name: string;
        last_name?: string;
      };
    }>
  >;
}

const MAX_MEMBERS_PER_GROUP = 120;

function rosterPath(chatId: number): string {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  const safeId = String(chatId).replace("-", "m");
  return `.bot/groups/${safeId}/MEMBERS.json`;
}

export class MemberRosterStore {
  private readonly sandbox: SandboxFs;
  private readonly cache = new Map<number, GroupRosterFile>();
  private readonly syncedAdminGroups = new Set<number>();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(sandbox: SandboxFs) {
    this.sandbox = sandbox;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async load(chatId: number): Promise<GroupRosterFile> {
    const cached = this.cache.get(chatId);
    if (cached) return cached;

    const rel = rosterPath(chatId);
    if (!(await this.sandbox.exists(rel))) {
      const empty: GroupRosterFile = {
        chatId,
        members: [],
        updatedAt: new Date().toISOString(),
      };
      this.cache.set(chatId, empty);
      return empty;
    }

    try {
      const raw = await this.sandbox.readTextFile(rel);
      const parsed = JSON.parse(raw) as Partial<GroupRosterFile>;
      const roster: GroupRosterFile = {
        chatId,
        members: Array.isArray(parsed.members)
          ? parsed.members.filter(
              (m): m is GroupMemberRecord =>
                Boolean(m) &&
                typeof m.userId === "number" &&
                typeof m.displayName === "string",
            )
          : [],
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date().toISOString(),
      };
      this.cache.set(chatId, roster);
      return roster;
    } catch {
      const empty: GroupRosterFile = {
        chatId,
        members: [],
        updatedAt: new Date().toISOString(),
      };
      this.cache.set(chatId, empty);
      return empty;
    }
  }

  private async save(roster: GroupRosterFile): Promise<void> {
    roster.updatedAt = new Date().toISOString();
    this.cache.set(roster.chatId, roster);
    await this.sandbox.writeTextFile(rosterPath(roster.chatId), `${JSON.stringify(roster, null, 2)}\n`);
  }

  /**
   * Records or updates a human member observed in a specific Telegram group.
   * Avoids redundant disk writes if nothing meaningful changed within 10 minutes.
   */
  public async recordMember(
    chatId: number,
    member: {
      userId: number;
      username?: string | undefined;
      displayName: string;
      isAdmin?: boolean | undefined;
    },
  ): Promise<void> {
    if (!Number.isSafeInteger(member.userId) || member.userId <= 0) return;

    const cleanName = member.displayName.trim() || String(member.userId);
    const cleanUsername = member.username?.trim().replace(/^@/, "") || undefined;

    const cached = this.cache.get(chatId);
    if (cached) {
      const hit = cached.members.find((m) => m.userId === member.userId);
      if (
        hit &&
        hit.displayName === cleanName &&
        hit.username === cleanUsername &&
        (member.isAdmin === undefined || hit.isAdmin === member.isAdmin) &&
        Date.now() - Date.parse(hit.lastSeenAt) < 10 * 60 * 1000
      ) {
        return;
      }
    }

    await this.enqueue(async () => {
      const roster = await this.load(chatId);
      const nowIso = new Date().toISOString();
      const idx = roster.members.findIndex((m) => m.userId === member.userId);
      const record: GroupMemberRecord = {
        userId: member.userId,
        ...(cleanUsername ? { username: cleanUsername } : {}),
        displayName: cleanName,
        ...(member.isAdmin !== undefined ? { isAdmin: member.isAdmin } : {}),
        lastSeenAt: nowIso,
      };

      if (idx >= 0) {
        const prev = roster.members[idx]!;
        roster.members[idx] = {
          ...prev,
          ...record,
          ...(member.isAdmin === undefined && prev.isAdmin !== undefined ? { isAdmin: prev.isAdmin } : {}),
        };
      } else {
        roster.members.push(record);
      }

      if (roster.members.length > MAX_MEMBERS_PER_GROUP) {
        roster.members.sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
        roster.members = roster.members.slice(0, MAX_MEMBERS_PER_GROUP);
      }

      await this.save(roster);
    });
  }

  /**
   * Pulls non-bot group administrators from Telegram API into this group's roster.
   */
  public async syncAdmins(
    chatId: number,
    api: ChatAdministratorsApi,
    force = false,
  ): Promise<number> {
    if (!force && this.syncedAdminGroups.has(chatId)) {
      return (await this.getMembers(chatId)).length;
    }
    try {
      const admins = await api.getChatAdministrators(chatId);
      for (const entry of admins) {
        if (entry.user.is_bot) continue;
        const fullName = [entry.user.first_name, entry.user.last_name].filter(Boolean).join(" ").trim();
        await this.recordMember(chatId, {
          userId: entry.user.id,
          username: entry.user.username,
          displayName: fullName || entry.user.username || String(entry.user.id),
          isAdmin: true,
        });
      }
      this.syncedAdminGroups.add(chatId);
    } catch {
      // Non-fatal if chat does not allow listing admins
    }
    return (await this.getMembers(chatId)).length;
  }

  public async getMembers(chatId: number): Promise<GroupMemberRecord[]> {
    const roster = await this.load(chatId);
    return [...roster.members];
  }

  public async formatForPrompt(chatId: number): Promise<string | undefined> {
    const members = await this.getMembers(chatId);
    if (members.length === 0) return undefined;
    return members
      .slice(0, 40)
      .map((m) => (m.username ? `- ${m.displayName} (@${m.username})` : `- ${m.displayName}`))
      .join("\n");
  }
}
