import { AsyncLocalStorage } from "node:async_hooks";
import type { Bot } from "grammy";
import { containsToolPayload, INVALID_MODEL_REPLY } from "../ai/action-schema.js";
import { normalizeVietnameseSearchText } from "../shared/text-vector.js";
import type { GroupMemoryDb } from "../storage/group-memory-db.js";
import type { MemberRosterStore } from "../storage/member-roster.js";

type MentionRequest = { action: "deny" | "allow" | "remind"; topic: string };
const words = (text: string) => normalizeVietnameseSearchText(text).replace(/[^a-z0-9_]+/g, " ").trim();

/** Only direct first-person instructions. A correction refers to the existing scope. */
export function mentionRequest(text: string): MentionRequest | undefined {
  if (text.length > 400 || !/\btag\b/i.test(text) || /["'“”‘’«»@?]/.test(text)) return;
  const sentence = text.split(/[.!;\n]/, 1)[0]!.normalize("NFC").toLowerCase();
  const first = words(sentence)
    .replace(/^(?:[a-z0-9_]+ ){1,3}oi /, "")
    .replace(/^(?:tu gio|tu nay|sau nay|ke tu bay gio|tu bay gio)(?: tro di)? /, "");
  if (/\b(?:bao|ke rang|noi rang|vi du|tai sao|khong cam|khong dung|dung cam|neu|anh ay|chi ay|ho noi)\b/.test(first)) return;
  const match = first.match(/^(?:(.*?) )?(cam(?: may| em| ban)?|dung(?: co)?|khong(?: duoc)?|cho phep) tag (anh|chi|em|tao|toi|minh|to|tui)(?: (.*))?$/);
  if (!match) return;
  const [, before = "", verb, , after = ""] = match;
  const prefix = before.replace(/^(?:anh|chi|tao|toi|minh|em|tui)(?: da)?(?: |$)/, "")
    .replace(/^(?:(?:khi|luc|neu) )?(?:noi ve|ban ve|nhac den|chuyen|chu de|ve) /, "");
  const suffix = after.replace(/(?:^| )(?:nua|lai|nhe|nha|nha may|ma|giup)(?: (?:nua|nhe|nha|ma))?(?: [a-z0-9_]+){0,2}$/, "").trim();
  const tail = suffix.match(/^(?:(?:khi|luc) )?(?:noi ve|ban ve|nhac den|vao chuyen|vao|ve|chu de|chuyen) (.+)$/);
  // Distinguish a reported question from a topic before folding Vietnamese tones.
  // Keep the conservative interpretation for ambiguous, unaccented wording.
  const question = /\bhoi\b/.test(prefix) && /(?:^|[^\p{L}])(?:hỏi|hoi)(?!\p{L})/u.test(sentence);
  if ((suffix && !tail) || (prefix && tail) || question || /\b(?:noi|bao|rang|khong|dung|cam|vi du)\b/.test(prefix)) return;
  const topic = prefix || tail?.[1] || "";
  const correction = !topic && (/(?:^| )ma$/.test(after) || /\bda cam\b/.test(first));
  return { action: verb === "cho phep" ? "allow" : correction ? "remind" : "deny", topic };
}

export interface MentionRestrictionEntry {
  seq: number;
  question: string;
  createdAt?: string | undefined;
  action: "deny" | "allow" | "remind";
  topic: string;
}

export interface MentionRestrictionState {
  deniedAll: boolean;
  deniedTopics: string[];
  events: MentionRestrictionEntry[];
  blockingEvent?: MentionRestrictionEntry | undefined;
}

/**
 * Evaluates a member's chronological interaction rows using the exact same rules
 * enforced at Telegram send-time so Web Admin and runtime guard never drift.
 */
export function evaluateMentionHistory(
  rows: Iterable<{ seq?: number | bigint; question?: unknown; created_at?: unknown }>,
): MentionRestrictionState {
  const denied = new Set<string>();
  const events: MentionRestrictionEntry[] = [];
  let blockingEvent: MentionRestrictionEntry | undefined;
  const topicBlockers = new Map<string, MentionRestrictionEntry>();

  for (const row of rows) {
    const question = String(row.question ?? "");
    const change = mentionRequest(question);
    if (!change) continue;
    const entry: MentionRestrictionEntry = {
      seq: Number(row.seq ?? 0),
      question,
      createdAt: typeof row.created_at === "string" ? row.created_at : undefined,
      action: change.action,
      topic: change.topic,
    };
    events.push(entry);
    if (change.action === "allow") {
      if (change.topic) {
        denied.delete(change.topic);
        topicBlockers.delete(change.topic);
      } else {
        denied.clear();
        topicBlockers.clear();
        blockingEvent = undefined;
      }
    } else if (change.action !== "remind" || !denied.size) {
      denied.add(change.topic);
      if (change.topic === "") blockingEvent = entry;
      else topicBlockers.set(change.topic, entry);
    }
  }

  const deniedTopics = [...denied].filter(t => t !== "");
  if (!blockingEvent && deniedTopics.length > 0) {
    blockingEvent = topicBlockers.get(deniedTopics[0]!);
  }
  return {
    deniedAll: denied.has(""),
    deniedTopics,
    events,
    blockingEvent,
  };
}

// Read only the member's own questions, including preferences older than the recent chat window.
function restrictions(db: GroupMemoryDb, chatId: number, userId: number): Set<string> {
  const rows = db.getGroupDatabase(chatId).prepare(
    "SELECT seq, question, created_at FROM interactions WHERE user_id = ? AND kind = 'qa' AND instr(lower(question), 'tag') > 0 ORDER BY seq",
  ).iterate(userId) as Iterable<{ seq?: number | bigint; question?: unknown; created_at?: unknown }>;
  const state = evaluateMentionHistory(rows);
  const denied = new Set<string>(state.deniedTopics);
  if (state.deniedAll) denied.add("");
  return denied;
}

export async function acknowledgeMentionRequest(db: GroupMemoryDb, chatId: number, userId: number,
  speaker: string, question: string, change: MentionRequest): Promise<string> {
  const scopes = restrictions(db, chatId, userId);
  const scoped = change.topic || (change.action === "remind" && scopes.size && !scopes.has(""));
  const answer = change.action === "allow"
    ? change.topic && scopes.has("") ? "Bạn vẫn đang tắt tag cho cả nhóm." : "Mình đã ghi nhận bạn cho phép tag lại."
    : scoped ? "Mình sẽ không tag bạn khi nhắc đến chủ đề bạn đã dặn trong nhóm này."
      : "Mình sẽ không tag bạn trong nhóm này nữa.";
  const saved = await db.recordInteraction({ chatId, userId, speaker, question, answer, kind: "qa" });
  return saved ? answer : "Mình chưa lưu được lựa chọn về tag. Bạn thử lại giúp mình nhé.";
}

interface Entity {
  type: string;
  offset: number;
  length: number;
  user?: { id: number };
  url?: string;
}
interface Message {
  chat_id?: string | number;
  text?: string;
  caption?: string;
  entities?: Entity[];
  caption_entities?: Entity[];
}

/** Telegram entity indices are UTF-16 offsets, like JS string indices. */
export async function protectMentions<T extends Message>(db: GroupMemoryDb, roster: MemberRosterStore,
  payload: T, request = ""): Promise<T> {
  const field = typeof payload.text === "string" ? "text" : "caption";
  const source = payload[field];
  if (!source) return payload;
  const key = field === "text" ? "entities" : "caption_entities";
  if (containsToolPayload(source)) return { ...payload, [field]: INVALID_MODEL_REPLY, [key]: [] };
  const chatId = Number(payload.chat_id);
  const entities = payload[key] ?? [];
  if (!Number.isSafeInteger(chatId) || chatId >= 0 || (!/@|tg:\/\/user/i.test(source)
    && !entities.some(e => e.type === "text_mention" || e.url?.startsWith("tg://user")))) return payload;

  const context = " " + words(request + "\n" + source) + " ";
  const decisions = new Map<number, boolean>();
  function blocked(id: number): boolean {
    if (!decisions.has(id)) {
      const scopes = restrictions(db, chatId, id);
      decisions.set(id, scopes.has("") || [...scopes].some(topic => context.includes(" " + topic + " ")));
    }
    return decisions.get(id)!;
  }
  const members = source.includes("@") ? await roster.getMembers(chatId) : [];
  const edits: Array<{ start: number; end: number }> = [];
  for (const match of source.matchAll(/(?<![\p{L}\p{N}_.])@([a-z0-9_]{2,32})\b/giu)) {
    const owner = members.find(m => m.username?.toLowerCase() === match[1]!.toLowerCase());
    if (owner && blocked(owner.userId)) edits.push({ start: match.index, end: match.index + 1 });
  }
  for (const link of source.matchAll(/<a\s+href=["']tg:\/\/user\?id=(\d+)["']\s*>(.*?)<\/a>|\[([^\]]*)\]\(tg:\/\/user\?id=(\d+)\)/gi)) {
    if (!blocked(Number(link[1] ?? link[4]))) continue;
    const start = link.index + (link[1] ? link[0].indexOf(">") + 1 : 1);
    edits.push({ start: link.index, end: start }, { start: start + (link[2] ?? link[3]!).length, end: link.index + link[0].length });
  }
  const keep = entities.filter(e => {
    const id = e.type === "text_mention" ? e.user?.id : Number(e.url?.match(/^tg:\/\/user\?id=(\d+)/i)?.[1]);
    if (id && blocked(id)) return false;
    return e.type !== "mention" || !edits.some(edit => edit.start === e.offset);
  });
  if (!edits.length && keep.length === entities.length) return payload;
  let text = source;
  for (const { start, end } of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, start) + text.slice(end);
  const shifted = (pos: number) => pos - edits.reduce((sum, e) => sum + Math.max(0, Math.min(e.end, pos) - e.start), 0);
  const adjusted = keep.map(e => ({ ...e, offset: shifted(e.offset), length: shifted(e.offset + e.length) - shifted(e.offset) }))
    .filter(e => e.length > 0);
  return { ...payload, [field]: text, ...(payload[key] ? { [key]: adjusted } : {}) };
}

export function installReplyGuard(bot: Bot, db: GroupMemoryDb, roster: MemberRosterStore): void {
  const incoming = new AsyncLocalStorage<{ chatId: number; request: string }>();
  bot.use((ctx, next) => ctx.chat
    ? incoming.run({ chatId: ctx.chat.id, request: ctx.msg?.text ?? ctx.msg?.caption ?? "" }, next)
    : next());
  bot.api.config.use(async (prev, method, payload, signal) => {
    if (!("text" in payload || "caption" in payload)) return prev(method, payload, signal);
    const turn = incoming.getStore();
    const message = payload as Message;
    const safe = await protectMentions(db, roster, message, turn?.chatId === message.chat_id ? turn?.request : "");
    return prev(method, safe as typeof payload, signal);
  });
}
