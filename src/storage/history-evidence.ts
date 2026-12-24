import { createHash } from "node:crypto";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import type { HistorySearchHit } from "./history-search.js";

export interface HistoryEvidenceOptions {
  senderUserId?: number | undefined;
  fromTimestamp?: string | undefined;
  toTimestamp?: string | undefined;
  sourceRef?: string | undefined;
  topicId?: number | undefined;
  contextRadius?: number | undefined;
  maxBytes?: number | undefined;
}

export interface HistoryEvidenceResult {
  hits: HistorySearchHit[];
  coverage: {
    mode: "search" | "source" | "recent";
    scope: "legacy_search" | "transcripts_only";
    complete: false;
    reasons: string[];
    scanMetrics: "measured" | "unavailable";
    scannedFiles: number;
    scannedLines: number;
    readBytes: number;
    omittedUnits: number;
    replyChain: "unknown" | "partial";
    artifacts: "unknown" | "references_only";
  };
}

export function transcriptSourceRef(chatId: number, date: string, line: number, raw: string): string {
  return `transcript:${chatId}:${date}:${line}:${createHash("sha256").update(raw).digest("hex")}`;
}

export function packHistoryEvidence(result: HistoryEvidenceResult, requestedBytes = 12_288): HistoryEvidenceResult {
  const maxBytes = Number.isFinite(requestedBytes) ? Math.max(1024, Math.min(24_576, Math.floor(requestedBytes))) : 12_288;
  const hits = result.hits;
  result.hits = [];
  for (const [index, hit] of hits.entries()) {
    result.hits.push(hit);
    // Reserve room for omission metadata; never cut text within an evidence unit.
    if (Buffer.byteLength(JSON.stringify(result), "utf8") + 128 > maxBytes) {
      result.hits.pop();
      result.coverage.omittedUnits++;
      if (result.coverage.mode === "source" && index === 0) {
        result.coverage.omittedUnits += hits.length - 1;
        break;
      }
    }
  }
  if (result.coverage.omittedUnits) result.coverage.reasons.push("output_budget");
  return result;
}

export function historyCoverage(scope: HistoryEvidenceResult["coverage"]["scope"], source = false): HistoryEvidenceResult["coverage"] {
  return { mode: source ? "source" : "search", scope, complete: false, reasons: ["bounded_local_snapshot"],
    scanMetrics: scope === "transcripts_only" ? "measured" : "unavailable",
    scannedFiles: 0, scannedLines: 0, readBytes: 0, omittedUnits: 0, replyChain: "unknown", artifacts: "unknown" };
}

export interface RecentMessage { id: number; speaker: string; text: string; timestamp: string }
type RecentSlot = { userId: number; message: RecentMessage };

interface RecentWindow {
  before: number;
  count: number;
  topicId?: number | undefined;
  maxBytes?: number | undefined;
  sanitize?: (value: string) => string;
}

/** Reserve positions before filtering. Never silently fill a private or conflicting slot with older content. */
export async function readRecentTranscript(
  sandbox: SandboxFs, db: GroupMemoryDb, chatId: number, options: RecentWindow,
) {
  const { before, count } = options;
  if (!Number.isSafeInteger(before) || before <= 0 || !Number.isSafeInteger(count) || count <= 0 || chatId >= 0) {
    throw new Error("Invalid history window");
  }
  const slots = new Map<number, RecentSlot | "conflict" | "invalid">();
  const { coverage } = await scanTranscript(sandbox, db, chatId, "", 0, { topicId: options.topicId }, { before, slots });
  const maxBytes = Number.isFinite(options.maxBytes) ? Math.min(24_576, Math.max(1024, options.maxBytes!)) : 24_576;
  const messages: RecentMessage[] = [];
  const selected: RecentSlot[] = [];
  // A policy snapshot is valid for one synchronous pass only. Re-read after model latency.
  const allowedNow = () => {
    const filter = db.getHistoricalEvidenceFilter(chatId);
    const optedOut = new Map<number, boolean>();
    return ({ userId, message }: RecentSlot) => {
      if (!optedOut.has(userId)) optedOut.set(userId, db.getMemberInsight(chatId, userId).optOut);
      return !optedOut.get(userId) && filter(message.text, userId) === message.text;
    };
  };
  const allowed = allowedNow();
  let conflicts = 0;
  let bytes = 2;
  const ids = [...slots.keys()].sort((a, b) => b - a).slice(0, Math.min(count, 500));
  if (count > 500) coverage.reasons.push("result_limit");
  for (const id of ids) {
    const slot = slots.get(id)!;
    if (slot === "conflict") conflicts++;
    if (typeof slot === "string" || !allowed(slot)) { coverage.omittedUnits++; continue; }
    const message = { ...slot.message };
    if (options.sanitize) {
      message.speaker = options.sanitize(message.speaker);
      message.text = options.sanitize(message.text);
    }
    if (!message.text.trim() || !message.speaker.trim()) { coverage.omittedUnits++; continue; }
    const size = Buffer.byteLength(JSON.stringify(message)) + (messages.length ? 1 : 0);
    if (bytes + size > maxBytes) {
      if (!coverage.reasons.includes("output_budget")) coverage.reasons.push("output_budget");
      coverage.omittedUnits++;
      continue;
    }
    bytes += size;
    selected.push(slot);
    messages.push(message);
  }
  const contiguous = messages.length === count && messages.every((m, i) => m.id === before - 1 - i);
  return { messages: messages.reverse(), contiguous, coverage, conflicts, isCurrent: () => selected.every(allowedNow()) };
}

export function readTranscriptEvidence(
  sandbox: SandboxFs, memoryDb: GroupMemoryDb | undefined, chatId: number, query: string,
  limit: number, options: HistoryEvidenceOptions,
): Promise<HistoryEvidenceResult> {
  return scanTranscript(sandbox, memoryDb, chatId, query, limit, options);
}

/** Reads optional source metadata and legacy records without inferring missing relationships. */
async function scanTranscript(
  sandbox: SandboxFs, memoryDb: GroupMemoryDb | undefined, chatId: number, query: string,
  limit: number, options: HistoryEvidenceOptions,
  recent?: { before: number; slots: Map<number, RecentSlot | "conflict" | "invalid"> },
): Promise<HistoryEvidenceResult> {
  if (!Number.isSafeInteger(chatId)) throw new Error("Invalid chat scope");
  const coverage = historyCoverage("transcripts_only", !!options.sourceRef);
  if (recent) coverage.mode = "recent";
  const result: HistoryEvidenceResult = { hits: [], coverage };
  const reason = (value: string) => { if (!coverage.reasons.includes(value)) coverage.reasons.push(value); };
  const parseTime = (value: string | undefined): number | undefined => {
    if (value === undefined) return undefined;
    if (!/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !Number.isFinite(Date.parse(value))) {
      throw new Error("History time filters require ISO timestamps with timezone");
    }
    return Date.parse(value);
  };
  const from = parseTime(options.fromTimestamp);
  const to = parseTime(options.toTimestamp);
  if (from !== undefined && to !== undefined && from > to) throw new Error("Invalid history time window");
  for (const id of [options.senderUserId, options.topicId]) {
    if (id !== undefined && (!Number.isSafeInteger(id) || id <= 0)) throw new Error("Invalid history filter ID");
  }
  const source = options.sourceRef?.match(/^transcript:(-?\d+):(\d{4}-\d{2}-\d{2}):(\d+):([a-f0-9]{64})$/);
  if (options.sourceRef && (!source || Number(source[1]) !== chatId || Number(source[3]) < 1)) {
    reason("source_unavailable"); return result;
  }
  // Obtain correction/opt-out policy before scanning; a disabled DB must not fall back to raw files.
  const filter = memoryDb?.getHistoricalEvidenceFilter(chatId) ?? ((text: string) => text);
  const optedOut = new Map<number, boolean>();
  const dir = `.bot/groups/${String(chatId).replace("-", "m")}`;
  if (!(await sandbox.exists(dir))) { reason("source_unavailable"); return result; }
  const entries = await sandbox.listDir(dir, { includeHidden: true, maxEntries: 1000 });
  if (entries.length >= 1000) reason("directory_limit");
  let files = entries
    .filter(file => file.type === "file" && /^transcript-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file.name))
    .sort((a, b) => b.name.localeCompare(a.name));
  if (source) files.sort((a, b) => Number(b.name === `transcript-${source[2]}.jsonl`) - Number(a.name === `transcript-${source[2]}.jsonl`));
  else files = files.filter(file => {
    const fileDate = file.name.slice(11, 21);
    return (from === undefined || fileDate >= new Date(from).toISOString().slice(0, 10))
      && (to === undefined || fileDate <= new Date(to).toISOString().slice(0, 10));
  });
  const normalize = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
  const tokens = normalize(query).split(/[^\p{L}\p{N}_]+/u).filter(Boolean).slice(0, 40);
  const radius = Math.max(0, Math.min(2, Math.floor(options.contextRadius ?? 1)));
  const scanned: Array<{ line: number; date: string; topicId: number | undefined; hit: HistorySearchHit }> = [];
  for (const [fileIndex, file] of files.entries()) {
    if (fileIndex >= 30 || coverage.scannedLines >= 10_000 || coverage.readBytes >= 2_097_152) {
      reason("scan_budget"); break;
    }
    if (file.size > 2_097_152 - coverage.readBytes) { reason("scan_budget"); continue; }
    let raw: string;
    try { raw = await sandbox.readTextFile(file.relativePath); } catch { reason("unreadable_file"); continue; }
    coverage.scannedFiles++;
    coverage.readBytes += Buffer.byteLength(raw, "utf8");
    if (coverage.readBytes > 2_097_152) { reason("scan_budget"); break; }
    const rows = raw.split(/\r?\n/);

    for (let step = 0; step < rows.length; step++) {
      const index = recent ? rows.length - 1 - step : step;
      if (coverage.scannedLines >= 10_000) { reason("scan_budget"); break; }
      const row = rows[index]!;
      if (!row.trim()) continue;
      coverage.scannedLines++;
      let entry: Record<string, unknown>;
      try { const parsed: unknown = JSON.parse(row); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) { reason("malformed_record"); continue; } entry = parsed as Record<string, unknown>; }
      catch { reason("malformed_record"); continue; }
      if (entry.chatId !== undefined && entry.chatId !== chatId) continue;
      const userId = typeof entry.userId === "number" && Number.isSafeInteger(entry.userId) && entry.userId > 0 ? entry.userId : undefined;
      const topicId = typeof entry.topicId === "number" && Number.isSafeInteger(entry.topicId) && entry.topicId > 0 ? entry.topicId : undefined;
      if (options.senderUserId !== undefined && userId !== options.senderUserId) continue;
      if (options.topicId !== undefined && topicId !== options.topicId) { if (topicId === undefined) reason("topic_metadata_missing"); continue; }
      const rawMessageId = entry.messageId ?? entry.tgMsgId;
      const messageId = typeof rawMessageId === "number" && Number.isSafeInteger(rawMessageId) && rawMessageId > 0 ? rawMessageId : undefined;
      const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "unknown";
      if (typeof entry.content !== "string" || typeof entry.speaker !== "string") {
        reason("malformed_record");
        if (recent && messageId !== undefined && messageId < recent.before) recent.slots.set(messageId, "invalid");
        continue;
      }
      if (recent) {
        if (messageId === undefined || messageId >= recent.before) continue;
        const previous = recent.slots.get(messageId);
        if (typeof previous === "string") continue;
        if (!userId || !Number.isFinite(Date.parse(timestamp)) || !entry.content.trim() || !entry.speaker.trim()) {
          recent.slots.set(messageId, "invalid");
        } else if (previous && (previous.userId !== userId || previous.message.text !== entry.content)) {
          recent.slots.set(messageId, "conflict");
        } else {
          recent.slots.set(messageId, { userId, message: { id: messageId, text: entry.content, speaker: entry.speaker, timestamp } });
        }
        continue;
      }
      if (userId !== undefined && memoryDb) {
        if (!optedOut.has(userId)) optedOut.set(userId, memoryDb.getMemberInsight(chatId, userId).optOut);
        if (optedOut.get(userId)) continue;
      }
      const time = Date.parse(timestamp);
      if ((from !== undefined || to !== undefined) && (!Number.isFinite(time) || (from !== undefined && time < from) || (to !== undefined && time > to))) continue;
      const sourceRef = transcriptSourceRef(chatId, file.name.slice(11, 21), index + 1, row);
      const text = filter(entry.content);
      if (!text.trim()) continue;
      const haystack = normalize(`${entry.speaker} ${text}`);
      const score = tokens.filter(token => haystack.includes(token)).length;
      if (!source && score === 0) continue;
      const replyToMessageId = typeof entry.replyToMessageId === "number" && Number.isSafeInteger(entry.replyToMessageId) && entry.replyToMessageId > 0
        ? entry.replyToMessageId : undefined;
      const artifactRefs = Array.isArray(entry.artifactRefs) && messageId !== undefined ? entry.artifactRefs.filter((ref): ref is string =>
        typeof ref === "string" && ref === `telegram-media:${chatId}:${messageId}`).slice(0, 1) : [];
      scanned.push({ line: index + 1, date: file.name.slice(11, 21), topicId, hit: { source: "transcript", sourceRef, timestamp,
        speaker: entry.speaker, text, score,
        ...(replyToMessageId !== undefined ? { replyToMessageId } : {}), ...(artifactRefs.length ? { artifactRefs } : {}), ...(userId !== undefined ? { userId } : {}),
        ...(topicId !== undefined ? { topicId } : {}), ...(messageId !== undefined ? { messageId } : {}) } });
    }
  }
  if (recent) return result;
  if (source) {
    const anchor = scanned.find(item => item.hit.sourceRef === options.sourceRef);
    if (anchor) {
      result.hits.push(anchor.hit);
      if (anchor.topicId !== undefined) {
        const seen = new Set<number>(anchor.hit.messageId === undefined ? [] : [anchor.hit.messageId]);
        let current = anchor.hit;
        for (let depth = 0; current.replyToMessageId !== undefined && depth < 6; depth++) {
          coverage.replyChain = "partial";
          if (seen.has(current.replyToMessageId)) { reason("reply_cycle"); break; }
          const parents = scanned.filter(item => item.hit.messageId === current.replyToMessageId && item.topicId === anchor.topicId);
          const unique = new Map(parents.map(item => [JSON.stringify([item.hit.text, item.hit.userId, item.hit.replyToMessageId]), item]));
          if (unique.size !== 1) { reason(unique.size > 1 ? "reply_conflict" : "reply_unavailable"); break; }
          current = [...unique.values()][0]!.hit;
          seen.add(current.messageId!); result.hits.push(current);
          if (depth === 5 && current.replyToMessageId !== undefined) reason("reply_depth_limit");
        }
        result.hits.push(...scanned.filter(item => item !== anchor && item.topicId === anchor.topicId
          && item.date === anchor.date && Math.abs(item.line - anchor.line) <= radius
          && !result.hits.includes(item.hit)).map(item => item.hit));
      } else reason("topic_metadata_missing");
    }
  } else result.hits.push(...scanned.map(item => item.hit));
  if (result.hits.some(hit => hit.artifactRefs?.length)) coverage.artifacts = "references_only";
  if (source && !result.hits.length) reason("source_unavailable");
  if (!source) result.hits.sort((a, b) => b.score - a.score || b.timestamp.localeCompare(a.timestamp));
  const cappedLimit = Number.isFinite(limit) ? Math.max(1, Math.min(15, Math.floor(limit))) : 6;
  if (result.hits.length > cappedLimit) reason("result_limit");
  result.hits = result.hits.slice(0, cappedLimit);
  return packHistoryEvidence(result, options.maxBytes);
}
