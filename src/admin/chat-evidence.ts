import { memberPhotoRequest } from "../shared/member-photo.js";
import { chatAvatar, type ChatAvatar } from "./chat-avatar.js";
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ConsoleData } from "./console-data.js";
import { ArchiveExtraction } from "./archive-extraction.js";
import { archiveDigest } from "../storage/account-archive-store.js";

export interface ChatCitation { id: string; group: string; title: string; source: string; text: string }
export interface ChatCoverage { group: string; title: string; hits: number; scanned: number; note: string }
export interface ChatEvidenceResult {
  summary?: boolean;
  profile?: { answer: string; avatar?: ChatAvatar };
  citations: ChatCitation[]; coverage: ChatCoverage[]; omittedGroups: number;
  validate: () => Promise<boolean>;
}
type Hit = Awaited<ReturnType<ConsoleData["retrieval"]>>["hits"][number];
type RetrievalCache = Map<string, ReturnType<ConsoleData["retrieval"]>>;
type Candidate = Omit<ChatCitation, "id"> & { valid: (cache: RetrievalCache) => Promise<boolean> };
const fingerprint = (hit: Hit) => createHash("sha256").update(JSON.stringify([hit.id, hit.text, hit.sourceRef])).digest("hex");
const normalize = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();
const stop = new Set("toi ban hay cho biet ve cua cac nhung trong nhom tin nhan duoc la va co khong mot nay do da se gi nao the tong hop tom tat gan day moi nhat noi dung luu tru trao doi chi tra loi tu bang chung tim thay kem nguon tham khao neu".split(" "));
export function chatKeywords(question: string) {
  return [...new Set((normalize(question).match(/[a-z0-9]+/g) ?? []).filter(s => s.length > 1 && !stop.has(s)))].slice(0, 12);
}

// Keep short corrections and replies. Standalone acknowledgements add little to a digest.
function summaryPriority(text: string, reply: boolean) {
  const words = normalize(text).match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!words.length) return -1;
  if (!reply && /^(ok+|oke+|okie|haha+|hehe+|hihi+|kk+|cam on|thanks?|vang|uh|ua|lol|da vang)$/.test(words.join(" "))) return -1;
  return Number(reply) + Number(words.length >= 5);
}

/** Read-only evidence. No publisher, job queue, archive writer or Telegram client. */
export class ChatEvidence {
  constructor(private readonly data: ConsoleData) {}

  private async botAllowed(hit: Hit, chatId: number, account: string, base: string) {
    if ("type" in hit) return true; // Archive retrieval already checks revisions and opt-outs.
    const file = `.bot/groups/m${-chatId}/memory.sqlite`;
    if (!await this.data.sandbox.exists(file)) return false;
    const db = new DatabaseSync(await this.data.sandbox.resolveSafePath(file), { readOnly: true });
    try {
      const excluded = new Set(db.prepare("SELECT user_id FROM member_insights WHERE opt_out=1").all().map(r => String(r.user_id)));
      const queries: Record<string, string> = {
        knowledge: "SELECT source_user_id AS author FROM knowledge_items WHERE id=? AND status='active' AND valid_until IS NULL",
        qa: "SELECT user_id AS author FROM interactions WHERE id=? AND kind='qa'",
        decision: "SELECT created_by AS author FROM group_decisions WHERE id=? AND status='open'",
        image_note: "SELECT uploaded_by AS author FROM rag_chunks WHERE id=?",
        doc_chunk: "SELECT uploaded_by AS author FROM rag_chunks WHERE id=?",
      };
      const sql = queries[hit.targetType];
      if (!sql) return false;
      const row = db.prepare(sql).get(hit.id);
      if (!row) return false;
      const author = String(row.author ?? "").replace(/^user:/, "");
      // Old display-name attribution cannot reliably exclude an opted-out author.
      if (excluded.has(author) || (excluded.size && !/^\d+$/.test(author))) return false;
      const linked = /(?:message|msg)[:#\s_-]*(\d+)|t\.me\/c\/\d+\/(\d+)|(?:img|voice):(-\d+):(\d+)/i.exec(hit.sourceRef ?? "");
      if (linked) {
        if (account === "bot" || (linked[3] && Number(linked[3]) !== chatId)) return false;
        const reader = new ArchiveExtraction(this.data.sandbox, () => true);
        return Boolean(await reader.eligible(base, Number(linked[1] ?? linked[2] ?? linked[4]), chatId, excluded));
      }
      return true;
    } catch { return false; } finally { db.close(); }
  }

  async collect(scope: string, question: string, signal: AbortSignal, progress: (done: number, total: number) => void): Promise<ChatEvidenceResult> {
    const photo = memberPhotoRequest(question.split("\n")[0] ?? "");
    if (photo) return chatAvatar(this.data, scope, photo, signal);
    const picker = scope === "all" ? await this.data.chatGroups() : { groups: [{ key: scope, title: (await this.data.chatScope(scope)).title }], omitted: 0 };
    const groups = picker.groups;
    const coverage: ChatCoverage[] = [], candidates: Candidate[][] = new Array(groups.length);
    const [current = "", previous = ""] = question.trim().split("\n");
    const followUp = /\b(vua tim|vua neu|noi tren|o tren|giai thich them|chi tiet hon|tin do|cac tin vua)\b/.test(normalize(current));
    const subject = followUp && previous ? previous : current;
    const terms = chatKeywords(subject);
    const recentSummary = !terms.length && /\b(tom tat|tong hop|gan day|moi nhat)\b/.test(normalize(subject));
    const summary = /\b(tom tat|tong hop|diem lai)\b/.test(normalize(current));
    const expanded = recentSummary && scope !== "all";
    const sourceLimit = expanded ? 32 : 12;
    const query = terms.join(" ") || subject.slice(0, 500);
    let next = 0, done = 0;
    const worker = async () => {
      while (next < groups.length) {
        signal.throwIfAborted();
        const index = next++, group = groups[index]!;
        const found: Candidate[] = []; candidates[index] = found;
        let scanned = 0;
        const notes = ["Tối đa " + sourceLimit + " trích đoạn cho câu trả lời."];
        try {
          const ref = await this.data.chatScope(group.key);
          const reader = new ArchiveExtraction(this.data.sandbox, () => true);
          const excluded = await reader.optedOut(ref.chatId);
          // A recency request needs the newest eligible rows, not keyword hits for "tóm tắt".
          if (recentSummary && ref.account !== "bot") {
            notes.push("Ưu tiên trao đổi có nội dung và phản hồi liên quan. Bỏ qua tin chỉ có biểu cảm hoặc tệp chưa có chú thích.");
          } else try {
            const result = await this.data.retrieval(group.key, query, undefined, { chat: true, signal });
            notes.push("Lượt nhanh: tối đa 5.000 mục trong một phần chỉ mục, 8 ứng viên và 4 lượt chắt lọc đã lưu; chọn nhóm/câu hỏi cụ thể để đối chiếu.");
            if (result.limited || result.trace.some(t => t.status === "error")) notes.push("Chỉ mục chưa đầy đủ hoặc có nguồn chưa đọc được.");
            if (!result.available) notes.push("Chưa có chỉ mục khả dụng.");
            for (const hit of result.hits) {
              signal.throwIfAborted();
              if (!await this.botAllowed(hit, ref.chatId, ref.account, ref.base)) continue;
              found.push({ group: group.key, title: group.title, source: `${"type" in hit ? hit.type : hit.targetType} · ${hit.label} · ${hit.sourceRef ?? hit.id}`.slice(0, 400), text: hit.text.slice(0, 1000),
                valid: async cache => {
                  const current = await this.data.chatScope(group.key);
                  if (current.base !== ref.base || current.title !== group.title) return false;
                  if ("type" in hit && hit.type === "archive_message") {
                    const source = hit.sources[0];
                    if (!source || hit.sources.length !== 1) return false;
                    const row = await reader.eligible(current.base, source.id, current.chatId, await reader.optedOut(current.chatId));
                    return row?.revision === source.revision && row.revision === archiveDigest(row.message);
                  }
                  if (!await this.botAllowed(hit, current.chatId, current.account, current.base)) return false;
                  const kind = "type" in hit ? "archive" : "bot";
                  const key = kind + ":" + group.key;
                  if (!cache.has(key)) cache.set(key, this.data.retrieval(group.key, query,
                    { sources: [kind], limit: 10, maxChars: 4000 }, { chat: true }));
                  const fresh = await cache.get(key)!;
                  return fresh.hits.some(h => fingerprint(h) === fingerprint(hit));
                } });
            }
          } catch { notes.push("Chưa đọc được chỉ mục; dùng phần archive đủ điều kiện."); }
          signal.throwIfAborted();
          if (ref.account !== "bot") {
            await reader.scope(ref.chatId, ref.account);
            let ids: number[] = [];
            try { ids = (await fs.readdir(await this.data.sandbox.resolveSafePath(`${ref.base}/messages`))).filter(s => /^[1-9]\d*$/.test(s)).map(Number).filter(Number.isSafeInteger).sort((a, b) => b - a); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
            const recent: Array<{ item: Candidate; score: number }> = [];
            const recentIds = ids.slice(0, expanded ? 48 : scope === "all" ? 30 : 150);
            for (let offset = 0; offset < recentIds.length; offset += 8) {
              signal.throwIfAborted();
              const batch = recentIds.slice(offset, offset + 8);
              const rows = await Promise.all(batch.map(async id => ({ id, row: await reader.eligible(ref.base, id, ref.chatId, excluded) })));
              for (const { id, row } of rows) {
                scanned++; if (!row || row.revision !== archiveDigest(row.message)) continue;
                const revision = row.revision, media = row.message.media;
                const replyTo = row.message.replyToMessageId;
                const raw = row.message.raw as { fwdFrom?: unknown; fwd_from?: unknown } | null;
                const forwarded = Boolean(raw?.fwdFrom ?? raw?.fwd_from);
                const priority = recentSummary ? summaryPriority(row.message.text, Boolean(replyTo)) : 0;
                if (priority < 0) continue;
                const text = `${row.message.text}${media ? `\n[Thông tin media, chưa đọc tệp] ${media.kind}: ${media.fileName}` : ""}`;
                const words = new Set(normalize(text).match(/[a-z0-9]+/g) ?? []);
                const score = terms.reduce((sum, term) => sum + Number(words.has(term)), 0);
                if (!text.trim() || (terms.length && !score)) continue;
                recent.push({ score: recentSummary ? priority : score, item: { group: group.key, title: group.title, source: `Tin #${id} · ${row.message.date}${forwarded ? " · Tin chuyển tiếp" : ""}${recentSummary && replyTo ? " · trả lời tin #" + replyTo : ""}${media ? " · chú thích/metadata media" : ""}`, text: text.slice(0, 1000),
                  valid: async () => {
                    const current = await this.data.chatScope(group.key);
                    if (current.base !== ref.base || current.title !== group.title) return false;
                    const fresh = await reader.eligible(current.base, id, current.chatId, await reader.optedOut(current.chatId));
                    return fresh?.revision === revision && fresh.revision === archiveDigest(fresh.message);
                  } } });
              }
              if (recentSummary && !expanded && recent.length >= 3) break;
            }
            // Keep the newest substantive messages, then fill the remaining budget from the wider window.
            if (expanded) {
              const ranked = [...recent.slice(0, 8), ...recent.slice(8).sort((a, b) => b.score - a.score)];
              const selected = new Set<string>();
              for (const row of ranked) {
                if (selected.size === sourceLimit) break;
                selected.add(row.item.text);
              }
              for (const row of recent) if (selected.delete(row.item.text)) found.push(row.item);
            } else found.push(...recent.sort((a, b) => b.score - a.score).slice(0, sourceLimit).map(x => x.item));
            notes.push(`Đã xét ${scanned}/${ids.length} tin archive gần nhất${ids.length > scanned ? "; còn lịch sử chưa quét trực tiếp" : ""}.`);
          } else notes.push("Chỉ có dữ liệu bot; chưa có archive bản gốc để đối chiếu đầy đủ.");
        } catch { notes.push("Nhóm chưa đọc được hoặc không còn được phép; đã bỏ qua."); found.length = 0; }
        coverage.push({ group: group.key, title: group.title, hits: found.length, scanned, note: notes.join(" ") });
        progress(++done, groups.length);
      }
    };
    await Promise.all(Array.from({ length: scope === "all" ? 4 : 1 }, worker));
    signal.throwIfAborted();
    // Round-robin preserves cross-group representation within the evidence budget.
    const relevance = (item: Candidate) => {
      const words = new Set(normalize(item.text).match(/[a-z0-9]+/g));
      return terms.reduce((sum, term) => sum + Number(words.has(term)), 0);
    };
    for (const group of candidates) group.sort((a, b) => relevance(b) - relevance(a));
    candidates.sort((a, b) => (b[0] ? relevance(b[0]) : -1) - (a[0] ? relevance(a[0]) : -1));
    const chosen: Candidate[] = []; const seen = new Set<string>(); let budget = 13000;
    for (let rank = 0; rank < Math.max(22, sourceLimit) && chosen.length < sourceLimit; rank++) for (const group of candidates) {
      const item = group?.[rank]; if (!item || chosen.length >= sourceLimit) continue;
      const key = `${item.group}:${item.text}`; if (seen.has(key)) continue;
      const available = budget - item.title.length - item.group.length - item.source.length - 30;
      if (available < 150) continue;
      const maxText = expanded ? Math.max(220, Math.floor(available / Math.max(1, group.length - rank)) - 120) : 850;
      const length = Math.min(850, maxText, available);
      const text = item.text.length > length ? item.text.slice(0, length - 1) + "…" : item.text;
      seen.add(key); chosen.push({ ...item, text }); budget -= item.title.length + item.group.length + item.source.length + text.length + 30;
    }
    return { summary, citations: chosen.map(({ valid: _, ...item }, i) => ({ ...item, id: `S${i + 1}` })), coverage,
      omittedGroups: scope === "all" ? picker.omitted : 0,
      validate: async () => {
        const cache: RetrievalCache = new Map();
        for (let i = 0; i < chosen.length; i += 4) {
          const checks = await Promise.all(chosen.slice(i, i + 4).map(item => item.valid(cache).catch(() => false)));
          if (checks.includes(false)) return false;
        }
        return true;
      } };
  }
}
