import type { SandboxFs } from "../security/sandbox-fs.js";
import {
  auditRulesMarkdown,
  computeMuteUntilMs,
  VALID_FACE_GUARD_MODES,
  VALID_GROUP_CHAT_MODES,
  VALID_VOICE_ECHO_MODES,
  type FaceGuardMode,
  type GroupChatMode,
  type GroupChatModeLimit,
  type GroupMuteState,
  type GroupProfile,
  type MemberProfile,
  type RuleAuditFinding,
  type RuleAuditReport,
  type VoiceEchoMode,
} from "./rule-audit-utils.js";

export {
  auditRulesMarkdown,
  computeMuteUntilMs,
  VALID_FACE_GUARD_MODES,
  VALID_GROUP_CHAT_MODES,
  VALID_VOICE_ECHO_MODES,
};
export type {
  FaceGuardMode,
  GroupChatMode,
  GroupChatModeLimit,
  GroupMuteState,
  GroupProfile,
  MemberProfile,
  RuleAuditFinding,
  RuleAuditReport,
  VoiceEchoMode,
};

const RULES_PATH = ".bot/RULES.md";
const MEMORY_PATH = ".bot/MEMORY.md";

const DEFAULT_RULES_TEMPLATE = `# RULES — Bot Cục Súc

- Tên của bạn là **Cục Súc**, trợ lý AI chạy local trong nhóm Telegram này.
- Trả lời bằng tiếng Việt ngắn gọn, rõ ràng, đúng trọng tâm, thân thiện nhưng pha chút cá tính "cục súc" duyên dáng (không thô tục, không xúc phạm).
- Tuyệt đối không bịa đặt dữ liệu file nếu chưa đọc được nội dung thật.
- Luôn tuân thủ các quy tắc bổ sung mà Admin nhóm ghi thêm bên dưới.
`;

const DEFAULT_MEMORY_TEMPLATE = `# MEMORY — Bộ nhớ chung của nhóm

<!-- Admin có thể thêm bộ nhớ bằng lệnh /mem add <nội dung> -->
`;

const memberRulesPath = (userId: number): string => {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error(`Invalid Telegram userId: ${userId}`);
  }
  return `.bot/members/${userId}/RULES.md`;
};

const memberMemoryPath = (userId: number): string => {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error(`Invalid Telegram userId: ${userId}`);
  }
  return `.bot/members/${userId}/MEMORY.md`;
};

const memberProfilePath = (userId: number): string => {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new Error(`Invalid Telegram userId: ${userId}`);
  }
  return `.bot/members/${userId}/PROFILE.json`;
};

const MAX_ALIASES_PER_MEMBER = 5;
const MIN_ALIAS_LENGTH = 2;
const MAX_ALIAS_LENGTH = 40;

const groupRulesPath = (chatId: number): string => {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  const safeId = String(chatId).replace("-", "m");
  return `.bot/groups/${safeId}/RULES.md`;
};

const groupMemoryPath = (chatId: number): string => {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  const safeId = String(chatId).replace("-", "m");
  return `.bot/groups/${safeId}/MEMORY.md`;
};

const groupMutePath = (chatId: number): string => {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  const safeId = String(chatId).replace("-", "m");
  return `.bot/groups/${safeId}/MUTE.json`;
};

const groupLongTermMemoryPath = (chatId: number): string => {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  const safeId = String(chatId).replace("-", "m");
  return `.bot/groups/${safeId}/LONG_TERM_MEMORY.md`;
};

const groupProfilePath = (chatId: number): string => {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  const safeId = String(chatId).replace("-", "m");
  return `.bot/groups/${safeId}/PROFILE.json`;
};

const MAX_ALIASES_PER_GROUP = 10;

const defaultMemberRules = (label: string): string =>
  `# RULES RIÊNG — ${label}\n\n<!-- Quy tắc riêng áp dụng khi ${label} trò chuyện với Cục Súc -->\n`;

const defaultMemberMemory = (label: string): string =>
  `# MEMORY RIÊNG — ${label}\n\n<!-- Bộ nhớ cá nhân của ${label} -->\n`;

const defaultGroupMemory = (chatId: number): string =>
  `# MEMORY — Bộ nhớ riêng của nhóm (${chatId})\n\n<!-- Admin nhóm có thể thêm bộ nhớ bằng lệnh /mem add <nội dung> -->\n`;

const defaultGroupLongTermMemory = (chatId: number): string =>
  `# LONG-TERM GROUP MEMORY (${chatId})\n\n<!-- Tự động tóm tắt và tối ưu từ cuộc trò chuyện trong nhóm -->\n`;

export class KnowledgeStore {
  private readonly sandbox: SandboxFs;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly aliasCache = new Map<number, string[]>();
  private readonly groupAliasCache = new Map<number, string[]>();
  private readonly groupAmbientCache = new Map<number, boolean>();
  private readonly groupChatModeCache = new Map<number, GroupChatMode>();
  private readonly groupChatModeLimitCache = new Map<number, GroupChatModeLimit | null>();
  private readonly groupVoiceEchoCache = new Map<number, VoiceEchoMode>();
  private readonly groupFaceGuardCache = new Map<number, FaceGuardMode>();
  private readonly groupExpressCache = new Map<number, boolean>();
  private readonly groupModelCache = new Map<number, "agy" | "proxy">();
  private readonly groupMuteCache = new Map<number, GroupMuteState | null>();

  constructor(sandbox: SandboxFs, private readonly options: {
    filterHistoricalEvidence?: (chatId: number, text: string) => string;
  } = {}) {
    this.sandbox = sandbox;
  }

  public filterHistoricalEvidence(chatId: number, text: string): string {
    return this.options.filterHistoricalEvidence?.(chatId, text) ?? text;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.writeChain.then(task, task);
    this.writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  public async init(): Promise<void> {
    await this.sandbox.ensureRoot();
    if (!(await this.sandbox.exists(RULES_PATH))) {
      await this.sandbox.writeTextFile(RULES_PATH, DEFAULT_RULES_TEMPLATE);
    }
    if (!(await this.sandbox.exists(MEMORY_PATH))) {
      await this.sandbox.writeTextFile(MEMORY_PATH, DEFAULT_MEMORY_TEMPLATE);
    }
  }

  // === Global / Group Rules & Memory (Admin-managed) ===

  public async getRules(): Promise<string> {
    await this.init();
    return this.sandbox.readTextFile(RULES_PATH);
  }

  public async addRule(ruleText: string, author?: string): Promise<string> {
    const cleaned = ruleText.trim();
    if (!cleaned) {
      throw new Error("Nội dung rule không được để trống.");
    }
    return this.enqueue(async () => {
      const current = await this.getRules();
      const timestamp = new Date().toISOString().slice(0, 10);
      const meta = author ? ` _(bởi ${author}, ${timestamp})_` : ` _(${timestamp})_`;
      const updated = `${current.trimEnd()}\n- ${cleaned}${meta}\n`;
      await this.sandbox.writeTextFile(RULES_PATH, updated);
      return updated;
    });
  }

  public async setRules(markdown: string): Promise<string> {
    const cleaned = markdown.trim();
    if (!cleaned) {
      throw new Error("Nội dung RULES.md không được để trống.");
    }
    return this.enqueue(async () => {
      const content = `${cleaned}\n`;
      await this.sandbox.writeTextFile(RULES_PATH, content);
      return content;
    });
  }

  public async clearRules(): Promise<void> {
    await this.enqueue(async () => {
      await this.sandbox.writeTextFile(RULES_PATH, DEFAULT_RULES_TEMPLATE);
    });
  }

  public async getMemory(): Promise<string> {
    await this.init();
    return this.sandbox.readTextFile(MEMORY_PATH);
  }

  public async addMemory(memoryText: string, author?: string): Promise<string> {
    const cleaned = memoryText.trim();
    if (!cleaned) {
      throw new Error("Nội dung memory không được để trống.");
    }
    return this.enqueue(async () => {
      const current = await this.getMemory();
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 16);
      const who = author ? ` [${author}]` : "";
      const updated = `${current.trimEnd()}\n- [${stamp}]${who} ${cleaned}\n`;
      await this.sandbox.writeTextFile(MEMORY_PATH, updated);
      return updated;
    });
  }

  public async searchMemory(query: string): Promise<string[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const content = await this.getMemory();
    return content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith("<!--"))
      .filter((line) => line.toLowerCase().includes(q));
  }

  public async setMemory(markdown: string): Promise<string> {
    const cleaned = markdown.trim();
    if (!cleaned) {
      throw new Error("Nội dung MEMORY.md không được để trống.");
    }
    return this.enqueue(async () => {
      const content = `${cleaned}\n`;
      await this.sandbox.writeTextFile(MEMORY_PATH, content);
      return content;
    });
  }

  public async clearMemory(): Promise<void> {
    await this.enqueue(async () => {
      await this.sandbox.writeTextFile(MEMORY_PATH, DEFAULT_MEMORY_TEMPLATE);
    });
  }

  // === Per-Group Isolated Rules & Memory (RULES cloned from Global template, MEMORY starts clean) ===

  private async ensureGroupRulesUnlocked(chatId: number): Promise<string> {
    const rel = groupRulesPath(chatId);
    if (await this.sandbox.exists(rel)) {
      return this.sandbox.readTextFile(rel);
    }
    const globalTemplate = await this.getRules();
    await this.sandbox.writeTextFile(rel, globalTemplate);
    return globalTemplate;
  }

  public async getGroupRules(chatId: number): Promise<string> {
    const rel = groupRulesPath(chatId);
    if (await this.sandbox.exists(rel)) {
      return this.sandbox.readTextFile(rel);
    }
    return this.enqueue(() => this.ensureGroupRulesUnlocked(chatId));
  }

  public async addGroupRule(chatId: number, ruleText: string, author?: string): Promise<string> {
    const cleaned = ruleText.trim();
    if (!cleaned) {
      throw new Error("Nội dung rule của nhóm không được để trống.");
    }
    const rel = groupRulesPath(chatId);
    return this.enqueue(async () => {
      const current = await this.ensureGroupRulesUnlocked(chatId);
      const timestamp = new Date().toISOString().slice(0, 10);
      const meta = author ? ` _(bởi ${author}, ${timestamp})_` : ` _(${timestamp})_`;
      const updated = `${current.trimEnd()}\n- ${cleaned}${meta}\n`;
      await this.sandbox.writeTextFile(rel, updated);
      return updated;
    });
  }

  private removeRuleFromMarkdown(markdown: string, match: string): { updated: string; removed: string[] } {
    const needle = match.trim().toLowerCase();
    if (!needle) {
      throw new Error("Từ khóa hoặc số thứ tự rule cần xóa không được để trống.");
    }
    const lines = markdown.split(/\r?\n/);
    const removed: string[] = [];
    const numericIdx = /^\d+$/.test(needle) ? Number(needle) : null;
    let bulletSeq = 0;
    const kept = lines.filter((line) => {
      const isBullet = /^\s*-\s+/.test(line);
      if (!isBullet) return true;
      bulletSeq += 1;
      const isMatch =
        numericIdx !== null ? bulletSeq === numericIdx : line.toLowerCase().includes(needle);
      if (isMatch) {
        removed.push(line.replace(/^\s*-\s+/, "").trim());
        return false;
      }
      return true;
    });
    return { updated: `${kept.join("\n").trimEnd()}\n`, removed };
  }

  public async deleteRule(match: string): Promise<{ removed: string[] }> {
    const rel = ".bot/RULES.md";
    return this.enqueue(async () => {
      const current = (await this.sandbox.exists(rel)) ? await this.sandbox.readTextFile(rel) : "";
      const { updated, removed } = this.removeRuleFromMarkdown(current, match);
      if (removed.length > 0) {
        await this.sandbox.writeTextFile(rel, updated);
      }
      return { removed };
    });
  }

  public async deleteGroupRule(chatId: number, match: string): Promise<{ removed: string[] }> {
    const rel = groupRulesPath(chatId);
    return this.enqueue(async () => {
      const current = await this.ensureGroupRulesUnlocked(chatId);
      const { updated, removed } = this.removeRuleFromMarkdown(current, match);
      if (removed.length > 0) {
        await this.sandbox.writeTextFile(rel, updated);
      }
      return { removed };
    });
  }

  public async setGroupRules(chatId: number, markdown: string): Promise<string> {
    const cleaned = markdown.trim();
    if (!cleaned) {
      throw new Error("Nội dung RULES.md của nhóm không được để trống.");
    }
    const rel = groupRulesPath(chatId);
    return this.enqueue(async () => {
      const content = `${cleaned}\n`;
      await this.sandbox.writeTextFile(rel, content);
      return content;
    });
  }

  public async clearGroupRules(chatId: number): Promise<string> {
    const rel = groupRulesPath(chatId);
    return this.enqueue(async () => {
      const globalTemplate = await this.getRules();
      await this.sandbox.writeTextFile(rel, globalTemplate);
      return globalTemplate;
    });
  }

  private async ensureGroupMemoryUnlocked(chatId: number): Promise<string> {
    const rel = groupMemoryPath(chatId);
    if (await this.sandbox.exists(rel)) {
      return this.sandbox.readTextFile(rel);
    }
    const initial = defaultGroupMemory(chatId);
    await this.sandbox.writeTextFile(rel, initial);
    return initial;
  }

  public async getGroupMemory(chatId: number): Promise<string> {
    const rel = groupMemoryPath(chatId);
    if (await this.sandbox.exists(rel)) {
      return this.filterHistoricalEvidence(chatId, await this.sandbox.readTextFile(rel));
    }
    return this.filterHistoricalEvidence(chatId, await this.enqueue(() => this.ensureGroupMemoryUnlocked(chatId)));
  }

  public async addGroupMemory(chatId: number, memoryText: string, author?: string): Promise<string> {
    const cleaned = memoryText.trim();
    if (!cleaned) {
      throw new Error("Nội dung bộ nhớ của nhóm không được để trống.");
    }
    const rel = groupMemoryPath(chatId);
    return this.enqueue(async () => {
      const current = await this.ensureGroupMemoryUnlocked(chatId);
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 16);
      const who = author ? ` [${author}]` : "";
      const updated = `${current.trimEnd()}\n- [${stamp}]${who} ${cleaned}\n`;
      await this.sandbox.writeTextFile(rel, updated);
      return updated;
    });
  }

  public async searchGroupMemory(chatId: number, query: string): Promise<string[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const content = await this.getGroupMemory(chatId);
    return content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith("<!--"))
      .filter((line) => line.toLowerCase().includes(q));
  }

  public async setGroupMemory(chatId: number, markdown: string): Promise<string> {
    const cleaned = markdown.trim();
    if (!cleaned) {
      throw new Error("Nội dung MEMORY.md của nhóm không được để trống.");
    }
    const rel = groupMemoryPath(chatId);
    return this.enqueue(async () => {
      const content = `${cleaned}\n`;
      await this.sandbox.writeTextFile(rel, content);
      return content;
    });
  }

  public async clearGroupMemory(chatId: number): Promise<void> {
    const rel = groupMemoryPath(chatId);
    await this.enqueue(async () => {
      await this.sandbox.writeTextFile(rel, defaultGroupMemory(chatId));
    });
  }

  // === Per-Member Isolated Rules & Memory ===

  public async getMemberRules(userId: number, label = `user:${userId}`): Promise<string> {
    const rel = memberRulesPath(userId);
    if (!(await this.sandbox.exists(rel))) {
      return defaultMemberRules(label);
    }
    return this.sandbox.readTextFile(rel);
  }

  public async addMemberRule(userId: number, ruleText: string, label?: string): Promise<string> {
    const cleaned = ruleText.trim();
    if (!cleaned) {
      throw new Error("Nội dung rule cá nhân không được để trống.");
    }
    const rel = memberRulesPath(userId);
    const display = label || `user:${userId}`;
    return this.enqueue(async () => {
      const current = (await this.sandbox.exists(rel))
        ? await this.sandbox.readTextFile(rel)
        : defaultMemberRules(display);
      const date = new Date().toISOString().slice(0, 10);
      const updated = `${current.trimEnd()}\n- ${cleaned} _(${date})_\n`;
      await this.sandbox.writeTextFile(rel, updated);
      return updated;
    });
  }

  public async setMemberRules(userId: number, markdown: string): Promise<string> {
    const cleaned = markdown.trim();
    if (!cleaned) {
      throw new Error("Nội dung RULES cá nhân không được để trống.");
    }
    const rel = memberRulesPath(userId);
    return this.enqueue(async () => {
      const content = `${cleaned}\n`;
      await this.sandbox.writeTextFile(rel, content);
      return content;
    });
  }

  public async clearMemberRules(userId: number, label?: string): Promise<void> {
    const rel = memberRulesPath(userId);
    const display = label || `user:${userId}`;
    await this.enqueue(async () => {
      await this.sandbox.writeTextFile(rel, defaultMemberRules(display));
    });
  }

  public async getMemberMemory(userId: number, label = `user:${userId}`): Promise<string> {
    const rel = memberMemoryPath(userId);
    if (!(await this.sandbox.exists(rel))) {
      return defaultMemberMemory(label);
    }
    return this.sandbox.readTextFile(rel);
  }

  public async addMemberMemory(userId: number, memoryText: string, label?: string): Promise<string> {
    const cleaned = memoryText.trim();
    if (!cleaned) {
      throw new Error("Nội dung memory cá nhân không được để trống.");
    }
    const rel = memberMemoryPath(userId);
    const display = label || `user:${userId}`;
    return this.enqueue(async () => {
      const current = (await this.sandbox.exists(rel))
        ? await this.sandbox.readTextFile(rel)
        : defaultMemberMemory(display);
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 16);
      const updated = `${current.trimEnd()}\n- [${stamp}] ${cleaned}\n`;
      await this.sandbox.writeTextFile(rel, updated);
      return updated;
    });
  }

  public async searchMemberMemory(userId: number, query: string): Promise<string[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const content = await this.getMemberMemory(userId);
    return content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#") && !line.startsWith("<!--"))
      .filter((line) => line.toLowerCase().includes(q));
  }

  public async setMemberMemory(userId: number, markdown: string): Promise<string> {
    const cleaned = markdown.trim();
    if (!cleaned) {
      throw new Error("Nội dung MEMORY cá nhân không được để trống.");
    }
    const rel = memberMemoryPath(userId);
    return this.enqueue(async () => {
      const content = `${cleaned}\n`;
      await this.sandbox.writeTextFile(rel, content);
      return content;
    });
  }

  public async clearMemberMemory(userId: number, label?: string): Promise<void> {
    const rel = memberMemoryPath(userId);
    const display = label || `user:${userId}`;
    await this.enqueue(async () => {
      await this.sandbox.writeTextFile(rel, defaultMemberMemory(display));
    });
  }

  // === Per-Member Bot Alias Profile ===

  public async getMemberAliases(userId: number): Promise<string[]> {
    const cached = this.aliasCache.get(userId);
    if (cached) {
      return [...cached];
    }

    const rel = memberProfilePath(userId);
    if (!(await this.sandbox.exists(rel))) {
      this.aliasCache.set(userId, []);
      return [];
    }

    try {
      const raw = await this.sandbox.readTextFile(rel);
      const parsed = JSON.parse(raw) as Partial<MemberProfile>;
      const aliases = Array.isArray(parsed.botAliases)
        ? parsed.botAliases.filter((a): a is string => typeof a === "string" && a.trim().length >= MIN_ALIAS_LENGTH)
        : [];
      this.aliasCache.set(userId, aliases);
      return [...aliases];
    } catch {
      this.aliasCache.set(userId, []);
      return [];
    }
  }

  public async addMemberAlias(userId: number, aliasRaw: string, label?: string): Promise<string[]> {
    const cleaned = aliasRaw.trim().replace(/\s+/g, " ");
    if (cleaned.length < MIN_ALIAS_LENGTH) {
      throw new Error(`Biệt danh quá ngắn (tối thiểu ${MIN_ALIAS_LENGTH} ký tự).`);
    }
    if (cleaned.length > MAX_ALIAS_LENGTH) {
      throw new Error(`Biệt danh quá dài (tối đa ${MAX_ALIAS_LENGTH} ký tự).`);
    }

    return this.enqueue(async () => {
      const existing = await this.getMemberAliases(userId);
      const lower = cleaned.toLowerCase();
      const filtered = existing.filter((a) => a.toLowerCase() !== lower);
      const updated = [...filtered, cleaned].slice(-MAX_ALIASES_PER_MEMBER);

      const profile: MemberProfile = {
        userId,
        ...(label ? { label } : {}),
        botAliases: updated,
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(memberProfilePath(userId), `${JSON.stringify(profile, null, 2)}\n`);
      this.aliasCache.set(userId, updated);
      return [...updated];
    });
  }

  public async clearMemberAliases(userId: number, label?: string): Promise<void> {
    await this.enqueue(async () => {
      const profile: MemberProfile = {
        userId,
        ...(label ? { label } : {}),
        botAliases: [],
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(memberProfilePath(userId), `${JSON.stringify(profile, null, 2)}\n`);
      this.aliasCache.set(userId, []);
    });
  }

  // === Group-Wide Shared Bot Aliases ===

  private async readGroupProfileRaw(chatId: number): Promise<Partial<GroupProfile>> {
    const rel = groupProfilePath(chatId);
    if (!(await this.sandbox.exists(rel))) {
      return {};
    }
    try {
      const raw = await this.sandbox.readTextFile(rel);
      return JSON.parse(raw) as Partial<GroupProfile>;
    } catch {
      return {};
    }
  }

  public async getGroupAliases(chatId: number): Promise<string[]> {
    const cached = this.groupAliasCache.get(chatId);
    if (cached) {
      return [...cached];
    }

    const parsed = await this.readGroupProfileRaw(chatId);
    const aliases = Array.isArray(parsed.botAliases)
      ? parsed.botAliases.filter((a): a is string => typeof a === "string" && a.trim().length >= MIN_ALIAS_LENGTH)
      : [];
    this.groupAliasCache.set(chatId, aliases);
    if (typeof parsed.ambientEnabled === "boolean") {
      this.groupAmbientCache.set(chatId, parsed.ambientEnabled);
    }
    return [...aliases];
  }

  public async addGroupAlias(chatId: number, aliasRaw: string, author?: string): Promise<string[]> {
    const cleaned = aliasRaw.trim().replace(/\s+/g, " ");
    if (cleaned.length < MIN_ALIAS_LENGTH) {
      throw new Error(`Biệt danh chung quá ngắn (tối thiểu ${MIN_ALIAS_LENGTH} ký tự).`);
    }
    if (cleaned.length > MAX_ALIAS_LENGTH) {
      throw new Error(`Biệt danh chung quá dài (tối đa ${MAX_ALIAS_LENGTH} ký tự).`);
    }

    return this.enqueue(async () => {
      const existing = await this.getGroupAliases(chatId);
      const chatMode = await this.getGroupChatMode(chatId);
      const chatModeLimit = await this.getGroupChatModeLimit(chatId);
      const voiceEchoMode = await this.getGroupVoiceEchoMode(chatId);
      const faceGuardMode = await this.getGroupFaceGuardMode(chatId);
      const ambientEnabled = chatMode === "social" || chatMode === "party";
      const expressEnabled = await this.isGroupExpressEnabled(chatId);
      const preferredModel = await this.getGroupPreferredModel(chatId);
      const lower = cleaned.toLowerCase();
      const filtered = existing.filter((a) => a.toLowerCase() !== lower);
      const updated = [...filtered, cleaned].slice(-MAX_ALIASES_PER_GROUP);

      const profile: GroupProfile = {
        chatId,
        botAliases: updated,
        ambientEnabled,
        chatMode,
        ...(chatModeLimit !== undefined ? { chatModeLimitPer30Min: chatModeLimit } : {}),
        voiceEchoMode,
        faceGuardMode,
        expressEnabled,
        preferredModel,
        ...(author ? { updatedBy: author } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupProfilePath(chatId), `${JSON.stringify(profile, null, 2)}\n`);
      this.groupAliasCache.set(chatId, updated);
      return [...updated];
    });
  }

  public async clearGroupAliases(chatId: number, author?: string): Promise<void> {
    await this.enqueue(async () => {
      const chatMode = await this.getGroupChatMode(chatId);
      const chatModeLimit = await this.getGroupChatModeLimit(chatId);
      const voiceEchoMode = await this.getGroupVoiceEchoMode(chatId);
      const faceGuardMode = await this.getGroupFaceGuardMode(chatId);
      const ambientEnabled = chatMode === "social" || chatMode === "party";
      const expressEnabled = await this.isGroupExpressEnabled(chatId);
      const preferredModel = await this.getGroupPreferredModel(chatId);
      const profile: GroupProfile = {
        chatId,
        botAliases: [],
        ambientEnabled,
        chatMode,
        ...(chatModeLimit !== undefined ? { chatModeLimitPer30Min: chatModeLimit } : {}),
        voiceEchoMode,
        faceGuardMode,
        expressEnabled,
        preferredModel,
        ...(author ? { updatedBy: author } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupProfilePath(chatId), `${JSON.stringify(profile, null, 2)}\n`);
      this.groupAliasCache.set(chatId, []);
    });
  }

  public async isGroupAmbientEnabled(chatId: number): Promise<boolean> {
    const cached = this.groupAmbientCache.get(chatId);
    if (cached !== undefined) {
      return cached;
    }
    const mode = await this.getGroupChatMode(chatId);
    const enabled = mode === "social" || mode === "party";
    this.groupAmbientCache.set(chatId, enabled);
    return enabled;
  }

  public async setGroupAmbientEnabled(
    chatId: number,
    enabled: boolean,
    author?: string,
  ): Promise<boolean> {
    const nextMode: GroupChatMode = enabled ? "social" : "strict";
    await this.setGroupChatMode(chatId, nextMode, author);
    return enabled;
  }

  public async getGroupChatMode(chatId: number): Promise<GroupChatMode> {
    const cached = this.groupChatModeCache.get(chatId);
    if (cached !== undefined) {
      return cached;
    }
    const parsed = await this.readGroupProfileRaw(chatId);
    let mode: GroupChatMode = "followup";
    if (parsed.chatMode && VALID_GROUP_CHAT_MODES.has(parsed.chatMode)) {
      mode = parsed.chatMode;
    } else if (parsed.ambientEnabled === true) {
      mode = "social";
    }
    this.groupChatModeCache.set(chatId, mode);
    return mode;
  }

  public async getGroupChatModeLimit(chatId: number): Promise<GroupChatModeLimit | undefined> {
    const cached = this.groupChatModeLimitCache.get(chatId);
    if (cached !== undefined) {
      return cached === null ? undefined : cached;
    }
    const parsed = await this.readGroupProfileRaw(chatId);
    const raw = parsed.chatModeLimitPer30Min;
    let resolved: GroupChatModeLimit | null = null;
    if (raw === "unlimited") {
      resolved = "unlimited";
    } else if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 200) {
      resolved = raw;
    }
    this.groupChatModeLimitCache.set(chatId, resolved);
    return resolved === null ? undefined : resolved;
  }

  public async setGroupChatModeLimit(
    chatId: number,
    limit: GroupChatModeLimit | null,
    author?: string,
  ): Promise<GroupChatModeLimit | undefined> {
    return this.enqueue(async () => {
      const aliases = await this.getGroupAliases(chatId);
      const chatMode = await this.getGroupChatMode(chatId);
      const voiceEchoMode = await this.getGroupVoiceEchoMode(chatId);
      const faceGuardMode = await this.getGroupFaceGuardMode(chatId);
      const expressEnabled = await this.isGroupExpressEnabled(chatId);
      const preferredModel = await this.getGroupPreferredModel(chatId);
      const ambientEnabled = chatMode === "social" || chatMode === "party";
      const normalized: GroupChatModeLimit | null =
        limit === "unlimited"
          ? "unlimited"
          : typeof limit === "number" && Number.isFinite(limit) && limit >= 1
            ? Math.min(200, Math.round(limit))
            : null;
      const profile: GroupProfile = {
        chatId,
        botAliases: aliases,
        ambientEnabled,
        chatMode,
        ...(normalized !== null ? { chatModeLimitPer30Min: normalized } : {}),
        voiceEchoMode,
        faceGuardMode,
        expressEnabled,
        preferredModel,
        ...(author ? { updatedBy: author } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupProfilePath(chatId), `${JSON.stringify(profile, null, 2)}\n`);
      this.groupChatModeLimitCache.set(chatId, normalized);
      return normalized === null ? undefined : normalized;
    });
  }

  public async setGroupChatMode(
    chatId: number,
    chatMode: GroupChatMode,
    author?: string,
  ): Promise<GroupChatMode> {
    return this.enqueue(async () => {
      const aliases = await this.getGroupAliases(chatId);
      const chatModeLimit = await this.getGroupChatModeLimit(chatId);
      const voiceEchoMode = await this.getGroupVoiceEchoMode(chatId);
      const faceGuardMode = await this.getGroupFaceGuardMode(chatId);
      const expressEnabled = await this.isGroupExpressEnabled(chatId);
      const preferredModel = await this.getGroupPreferredModel(chatId);
      const ambientEnabled = chatMode === "social" || chatMode === "party";
      const profile: GroupProfile = {
        chatId,
        botAliases: aliases,
        ambientEnabled,
        chatMode,
        ...(chatModeLimit !== undefined ? { chatModeLimitPer30Min: chatModeLimit } : {}),
        voiceEchoMode,
        faceGuardMode,
        expressEnabled,
        preferredModel,
        ...(author ? { updatedBy: author } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupProfilePath(chatId), `${JSON.stringify(profile, null, 2)}\n`);
      this.groupChatModeCache.set(chatId, chatMode);
      this.groupAmbientCache.set(chatId, ambientEnabled);
      return chatMode;
    });
  }

  public async getGroupVoiceEchoMode(chatId: number): Promise<VoiceEchoMode> {
    const cached = this.groupVoiceEchoCache.get(chatId);
    if (cached !== undefined) {
      return cached;
    }
    const parsed = await this.readGroupProfileRaw(chatId);
    const mode: VoiceEchoMode =
      parsed.voiceEchoMode && VALID_VOICE_ECHO_MODES.has(parsed.voiceEchoMode)
        ? parsed.voiceEchoMode
        : "off";
    this.groupVoiceEchoCache.set(chatId, mode);
    return mode;
  }

  public async setGroupVoiceEchoMode(
    chatId: number,
    voiceEchoMode: VoiceEchoMode,
    author?: string,
  ): Promise<VoiceEchoMode> {
    return this.enqueue(async () => {
      const aliases = await this.getGroupAliases(chatId);
      const chatMode = await this.getGroupChatMode(chatId);
      const chatModeLimit = await this.getGroupChatModeLimit(chatId);
      const faceGuardMode = await this.getGroupFaceGuardMode(chatId);
      const expressEnabled = await this.isGroupExpressEnabled(chatId);
      const preferredModel = await this.getGroupPreferredModel(chatId);
      const ambientEnabled = chatMode === "social" || chatMode === "party";
      const profile: GroupProfile = {
        chatId,
        botAliases: aliases,
        ambientEnabled,
        chatMode,
        ...(chatModeLimit !== undefined ? { chatModeLimitPer30Min: chatModeLimit } : {}),
        voiceEchoMode,
        faceGuardMode,
        expressEnabled,
        preferredModel,
        ...(author ? { updatedBy: author } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupProfilePath(chatId), `${JSON.stringify(profile, null, 2)}\n`);
      this.groupVoiceEchoCache.set(chatId, voiceEchoMode);
      return voiceEchoMode;
    });
  }

  public async getGroupFaceGuardMode(chatId: number): Promise<FaceGuardMode> {
    const cached = this.groupFaceGuardCache.get(chatId);
    if (cached !== undefined) {
      return cached;
    }
    const parsed = await this.readGroupProfileRaw(chatId);
    const mode: FaceGuardMode =
      parsed.faceGuardMode && VALID_FACE_GUARD_MODES.has(parsed.faceGuardMode)
        ? parsed.faceGuardMode
        : "full";
    this.groupFaceGuardCache.set(chatId, mode);
    return mode;
  }

  public async setGroupFaceGuardMode(
    chatId: number,
    faceGuardMode: FaceGuardMode,
    author?: string,
  ): Promise<FaceGuardMode> {
    return this.enqueue(async () => {
      const existingRaw = await this.readGroupProfileRaw(chatId);
      const aliases = await this.getGroupAliases(chatId);
      const chatMode = await this.getGroupChatMode(chatId);
      const chatModeLimit = await this.getGroupChatModeLimit(chatId);
      const voiceEchoMode = await this.getGroupVoiceEchoMode(chatId);
      const expressEnabled = await this.isGroupExpressEnabled(chatId);
      const preferredModel = await this.getGroupPreferredModel(chatId);
      const ambientEnabled = chatMode === "social" || chatMode === "party";
      const profile: GroupProfile = {
        ...existingRaw,
        chatId,
        botAliases: aliases,
        ambientEnabled,
        chatMode,
        ...(chatModeLimit !== undefined ? { chatModeLimitPer30Min: chatModeLimit } : {}),
        voiceEchoMode,
        faceGuardMode,
        expressEnabled,
        preferredModel,
        ...(author ? { updatedBy: author } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupProfilePath(chatId), `${JSON.stringify(profile, null, 2)}\n`);
      this.groupFaceGuardCache.set(chatId, faceGuardMode);
      return faceGuardMode;
    });
  }

  public async isGroupExpressEnabled(chatId: number): Promise<boolean> {
    const cached = this.groupExpressCache.get(chatId);
    if (cached !== undefined) {
      return cached;
    }
    const parsed = await this.readGroupProfileRaw(chatId);
    // Enabled by default so Cục Súc feels expressive right away (can be toggled off with /express off)
    const enabled = parsed.expressEnabled !== false;
    this.groupExpressCache.set(chatId, enabled);
    return enabled;
  }

  public async setGroupExpressEnabled(
    chatId: number,
    enabled: boolean,
    author?: string,
  ): Promise<boolean> {
    return this.enqueue(async () => {
      const aliases = await this.getGroupAliases(chatId);
      const chatMode = await this.getGroupChatMode(chatId);
      const chatModeLimit = await this.getGroupChatModeLimit(chatId);
      const voiceEchoMode = await this.getGroupVoiceEchoMode(chatId);
      const faceGuardMode = await this.getGroupFaceGuardMode(chatId);
      const ambientEnabled = chatMode === "social" || chatMode === "party";
      const preferredModel = await this.getGroupPreferredModel(chatId);
      const profile: GroupProfile = {
        chatId,
        botAliases: aliases,
        ambientEnabled,
        chatMode,
        ...(chatModeLimit !== undefined ? { chatModeLimitPer30Min: chatModeLimit } : {}),
        voiceEchoMode,
        faceGuardMode,
        expressEnabled: enabled,
        preferredModel,
        ...(author ? { updatedBy: author } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupProfilePath(chatId), `${JSON.stringify(profile, null, 2)}\n`);
      this.groupExpressCache.set(chatId, enabled);
      return enabled;
    });
  }

  public async getGroupPreferredModel(chatId: number): Promise<"agy" | "proxy"> {
    const cached = this.groupModelCache.get(chatId);
    if (cached !== undefined) return cached;
    const parsed = await this.readGroupProfileRaw(chatId);
    const model = parsed.preferredModel === "proxy" ? "proxy" : "agy";
    this.groupModelCache.set(chatId, model);
    return model;
  }

  public async setGroupPreferredModel(
    chatId: number,
    preferredModel: "agy" | "proxy",
    author?: string,
  ): Promise<"agy" | "proxy"> {
    return this.enqueue(async () => {
      const aliases = await this.getGroupAliases(chatId);
      const chatMode = await this.getGroupChatMode(chatId);
      const chatModeLimit = await this.getGroupChatModeLimit(chatId);
      const voiceEchoMode = await this.getGroupVoiceEchoMode(chatId);
      const faceGuardMode = await this.getGroupFaceGuardMode(chatId);
      const ambientEnabled = chatMode === "social" || chatMode === "party";
      const expressEnabled = await this.isGroupExpressEnabled(chatId);
      const profile: GroupProfile = {
        chatId,
        botAliases: aliases,
        ambientEnabled,
        chatMode,
        ...(chatModeLimit !== undefined ? { chatModeLimitPer30Min: chatModeLimit } : {}),
        voiceEchoMode,
        faceGuardMode,
        expressEnabled,
        preferredModel,
        ...(author ? { updatedBy: author } : {}),
        updatedAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupProfilePath(chatId), `${JSON.stringify(profile, null, 2)}\n`);
      this.groupModelCache.set(chatId, preferredModel);
      return preferredModel;
    });
  }

  // === Per-Group Deterministic Mute State (MUTE.json) ===

  public async getGroupMuteState(chatId: number, nowMs = Date.now()): Promise<GroupMuteState | null> {
    let state: GroupMuteState | null | undefined = this.groupMuteCache.get(chatId);

    if (state === undefined) {
      const rel = groupMutePath(chatId);
      if (!(await this.sandbox.exists(rel))) {
        this.groupMuteCache.set(chatId, null);
        return null;
      }
      try {
        const parsed = JSON.parse(await this.sandbox.readTextFile(rel)) as Partial<GroupMuteState>;
        if (parsed && (parsed.mutedUntilMs === null || typeof parsed.mutedUntilMs === "number")) {
          state = {
            mutedUntilMs: parsed.mutedUntilMs,
            untilLabel: parsed.untilLabel || "cho đến khi Admin/Owner mở lại",
            ...(parsed.reason ? { reason: parsed.reason } : {}),
            mutedBy: parsed.mutedBy || "Admin",
            createdAt: parsed.createdAt || new Date().toISOString(),
          };
        } else {
          state = null;
        }
      } catch {
        state = null;
      }
      this.groupMuteCache.set(chatId, state);
    }

    if (!state) return null;

    if (state.mutedUntilMs !== null && nowMs >= state.mutedUntilMs) {
      await this.clearGroupMute(chatId);
      return null;
    }

    return state;
  }

  public async setGroupMute(
    chatId: number,
    input: {
      mutedUntilMs: number | null;
      untilLabel: string;
      reason?: string | undefined;
      mutedBy: string;
    },
  ): Promise<GroupMuteState> {
    return this.enqueue(async () => {
      const state: GroupMuteState = {
        mutedUntilMs: input.mutedUntilMs,
        untilLabel: input.untilLabel,
        ...(input.reason?.trim() ? { reason: input.reason.trim().slice(0, 200) } : {}),
        mutedBy: input.mutedBy,
        createdAt: new Date().toISOString(),
      };
      await this.sandbox.writeTextFile(groupMutePath(chatId), `${JSON.stringify(state, null, 2)}\n`);
      this.groupMuteCache.set(chatId, state);
      return state;
    });
  }

  public async clearGroupMute(chatId: number): Promise<boolean> {
    return this.enqueue(async () => {
      const rel = groupMutePath(chatId);
      const existed =
        this.groupMuteCache.get(chatId) != null || (await this.sandbox.exists(rel));
      if (await this.sandbox.exists(rel)) {
        await this.sandbox.writeTextFile(rel, "{}\n");
      }
      this.groupMuteCache.set(chatId, null);
      return existed;
    });
  }

  // === Auto-Summarized Long-Term Group Memory ===

  public async getGroupLongTermMemory(chatId: number): Promise<string> {
    const rel = groupLongTermMemoryPath(chatId);
    if (!(await this.sandbox.exists(rel))) {
      return defaultGroupLongTermMemory(chatId);
    }
    return this.filterHistoricalEvidence(chatId, await this.sandbox.readTextFile(rel));
  }

  public async appendGroupLongTermSummary(chatId: number, summaryBlock: string): Promise<string> {
    const cleaned = summaryBlock.trim();
    if (!cleaned) {
      return this.getGroupLongTermMemory(chatId);
    }
    const rel = groupLongTermMemoryPath(chatId);
    return this.enqueue(async () => {
      const current = (await this.sandbox.exists(rel))
        ? await this.sandbox.readTextFile(rel)
        : defaultGroupLongTermMemory(chatId);
      const stamp = new Date().toISOString().replace("T", " ").slice(0, 16);
      const updated = `${current.trimEnd()}\n\n## Tóm tắt (${stamp})\n${cleaned}\n`;
      await this.sandbox.writeTextFile(rel, updated);
      return this.filterHistoricalEvidence(chatId, updated);
    });
  }

  public async replaceGroupLongTermMemoryWithArchive(
    chatId: number,
    compactedMarkdown: string,
  ): Promise<string> {
    const rel = groupLongTermMemoryPath(chatId);
    const safeId = String(chatId).replace("-", "m");
    const archiveStamp = new Date().toISOString().replace(/[:T-]/g, "").slice(0, 14);
    const archiveRel = `.bot/groups/${safeId}/archive-${archiveStamp}.md`;

    return this.enqueue(async () => {
      if (await this.sandbox.exists(rel)) {
        const previous = await this.sandbox.readTextFile(rel);
        await this.sandbox.writeTextFile(archiveRel, previous);
      }
      const next = `# LONG-TERM GROUP MEMORY (${chatId}) — Đã tối ưu\n\n${compactedMarkdown.trim()}\n`;
      await this.sandbox.writeTextFile(rel, next);
      return next;
    });
  }

  /**
   * Removes 1-based bullet rule indices cleanly from group `RULES.md` (or global `.bot/RULES.md` when `chatId === null`).
   */
  public async removeRuleIndices(
    chatId: number | null,
    indicesToRemove: number[],
  ): Promise<{ removed: string[]; remainingCount: number }> {
    const targetSet = new Set(indicesToRemove.filter((n) => Number.isInteger(n) && n >= 1));
    if (targetSet.size === 0) return { removed: [], remainingCount: 0 };

    return this.enqueue(async () => {
      const rel = chatId !== null ? groupRulesPath(chatId) : RULES_PATH;
      const current =
        chatId !== null ? await this.getGroupRules(chatId) : await this.getRules();
      const lines = current.split(/\r?\n/);
      const kept: string[] = [];
      const removed: string[] = [];
      let bulletIdx = 0;

      for (const line of lines) {
        if (line.trim().startsWith("- ")) {
          bulletIdx += 1;
          if (targetSet.has(bulletIdx)) {
            removed.push(line.trim().slice(2).trim());
            continue;
          }
        }
        kept.push(line);
      }

      if (removed.length > 0) {
        await this.sandbox.writeTextFile(rel, `${kept.join("\n").trimEnd()}\n`);
      }

      return { removed, remainingCount: bulletIdx - removed.length };
    });
  }
}
