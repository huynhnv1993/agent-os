import type { TextEmbedder } from "../shared/interfaces.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import { getLocalTimeParts } from "./job-scheduler.js";
import { historyCoverage, packHistoryEvidence, readTranscriptEvidence, transcriptSourceRef, type HistoryEvidenceOptions, type HistoryEvidenceResult } from "./history-evidence.js";

export interface HistorySearchHit {
  sourceRef?: string;
  userId?: number;
  topicId?: number;
  messageId?: number;
  replyToMessageId?: number;
  artifactRefs?: string[];
  source: string;
  timestamp: string;
  speaker: string;
  text: string;
  score: number;
}

interface RawTranscriptEntry {
  timestamp?: string;
  speaker?: string;
  content?: string;
}

function stripAccents(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
}

function tokenize(input: string): string[] {
  return stripAccents(input)
    .toLowerCase()
    .split(/[^a-z0-9@_]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
}

function groupDir(chatId: number): string {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  return `.bot/groups/${String(chatId).replace("-", "m")}`;
}

/**
 * Zero-dependency local Mini-RAG search across per-group JSONL transcripts,
 * MEMORY.md, LONG_TERM_MEMORY.md, and archived summaries.
 * Strictly isolated by chatId (never leaks messages across groups).
 */
export class GroupHistorySearch {
  private readonly sandbox: SandboxFs;
  private readonly memoryDb: GroupMemoryDb | undefined;
  private readonly embedder: TextEmbedder | undefined;

  constructor(sandbox: SandboxFs, memoryDb?: GroupMemoryDb, embedder?: TextEmbedder) {
    this.sandbox = sandbox;
    this.memoryDb = memoryDb;
    this.embedder = embedder;
  }

  public async searchEvidence(chatId: number, query: string, limit = 6, options: HistoryEvidenceOptions = {}): Promise<HistoryEvidenceResult> {
    if (options.sourceRef || options.senderUserId !== undefined || options.fromTimestamp || options.toTimestamp || options.topicId !== undefined) {
      return readTranscriptEvidence(this.sandbox, this.memoryDb, chatId, query, limit, options);
    }
    // Fail closed before the legacy search's best-effort DB fallback.
    this.memoryDb?.getHistoricalEvidenceFilter(chatId);
    return packHistoryEvidence({ hits: await this.search(chatId, query, limit, { wholeUnits: true }), coverage: historyCoverage("legacy_search") }, options.maxBytes);
  }

  public async search(chatId: number, query: string, limit = 6, options: { wholeUnits?: boolean } = {}): Promise<HistorySearchHit[]> {
    const cleanQuery = query.trim();
    if (!cleanQuery) return [];

    const hits: HistorySearchHit[] = [];

    // 1. Hybrid RAG (FTS5 BM25 + Local Vector Cosine RRF) across KB, Q&A, and open decisions
    if (this.memoryDb) {
      try {
        const queryVector = this.embedder ? await this.embedder.embed(cleanQuery) : null;
        const hybridHits = this.memoryDb.searchHybrid(chatId, cleanQuery, {
          queryVector,
          model: this.embedder?.modelId,
          limit,
        });
        for (const h of hybridHits) {
          const tag =
            h.vectorRank && h.bm25Rank
              ? "Hybrid BM25+Vector"
              : h.vectorRank
                ? `Semantic Vector cos=${h.cosine ?? ""}`
                : "SQLite FTS5";
          hits.push({
            source: `${h.targetType.toUpperCase()} (${tag})`,
            timestamp: h.timestamp,
            speaker: h.label,
            text: h.text,
            score: 18 + h.score * 400,
          });
        }

        const dbHits = this.memoryDb.search(chatId, cleanQuery, { limit });
        for (const h of dbHits) {
          hits.push({
            source: h.source === "knowledge" ? "KB (SQLite FTS5)" : "Q&A/Chat (SQLite FTS5)",
            timestamp: h.timestamp,
            speaker: h.speaker,
            text: h.text,
            score: h.score + (h.source === "knowledge" ? 12 : 6),
          });
        }
      } catch {
        // Non-fatal; fall back to JSONL/Markdown scan below
      }
    }

    const dir = groupDir(chatId);
    if (!(await this.sandbox.exists(dir))) {
      return hits.slice(0, Math.max(1, Math.min(15, limit)));
    }

    const normalizedQuery = stripAccents(cleanQuery).toLowerCase();
    const queryTokens = Array.from(new Set(tokenize(cleanQuery)));
    if (queryTokens.length === 0 && normalizedQuery.length < 2) {
      return hits.slice(0, Math.max(1, Math.min(15, limit)));
    }

    const entries = await this.sandbox.listDir(dir, { includeHidden: true });

    // Sort transcript files newest-first and scan up to 30 most recent days
    const transcriptFiles = entries
      .filter((e) => e.type === "file" && /^transcript-\d{4}-\d{2}-\d{2}\.jsonl$/.test(e.name))
      .sort((a, b) => b.name.localeCompare(a.name))
      .slice(0, 30);

    for (let fileIdx = 0; fileIdx < transcriptFiles.length; fileIdx += 1) {
      const file = transcriptFiles[fileIdx]!;
      const recencyBonus = Math.max(0, 1.5 - fileIdx * 0.08);
      let raw: string;
      try {
        raw = await this.sandbox.readTextFile(file.relativePath);
      } catch {
        continue;
      }

      const filterEvidence = this.memoryDb?.getHistoricalEvidenceFilter(chatId) ?? ((text: string) => text);
      for (const [lineIndex, line] of raw.split(/\r?\n/).entries()) {
        if (!line.trim()) continue;
        let parsed: RawTranscriptEntry;
        try {
          parsed = JSON.parse(line) as RawTranscriptEntry;
        } catch {
          continue;
        }
        if (!parsed || typeof parsed.content !== "string" || (parsed.speaker !== undefined && typeof parsed.speaker !== "string")) continue;
        const originalText = (parsed.content ?? "").trim();
        const text = filterEvidence(originalText);
        const speaker = (parsed.speaker ?? "Unknown").trim();
        if (!text) continue;

        const haystack = stripAccents(`${speaker} ${text}`).toLowerCase();
        const score = this.scoreText(haystack, normalizedQuery, queryTokens) + recencyBonus;
        if (score > recencyBonus) {
          hits.push({
            source: file.name,
            sourceRef: transcriptSourceRef(chatId, file.name.slice(11, 21), lineIndex + 1, line),
            timestamp: (parsed.timestamp ?? "").replace("T", " ").slice(0, 16),
            speaker,
            text,
            score,
          });
        }
      }
    }

    // Also search MEMORY.md, LONG_TERM_MEMORY.md, and archive-*.md inside THIS group
    const markdownFiles = entries.filter(
      (e) =>
        e.type === "file" &&
        (e.name === "MEMORY.md" ||
          e.name === "LONG_TERM_MEMORY.md" ||
          /^archive-.*\.md$/.test(e.name)),
    );

    for (const file of markdownFiles) {
      let raw: string;
      try {
        raw = await this.sandbox.readTextFile(file.relativePath);
      } catch {
        continue;
      }
      const filterEvidence = this.memoryDb?.getHistoricalEvidenceFilter(chatId) ?? ((text: string) => text);
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = filterEvidence(line).trim();
        if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("<!--")) continue;
        const haystack = stripAccents(trimmed).toLowerCase();
        const score = this.scoreText(haystack, normalizedQuery, queryTokens) + 1.0;
        if (score > 1.0) {
          hits.push({
            source: file.name,
            timestamp: file.name,
            speaker: "Memory",
            text: trimmed,
            score,
          });
        }
      }
    }

    hits.sort((a, b) => b.score - a.score);
    const deduped: HistorySearchHit[] = [];
    const seen = new Set<string>();
    for (const hit of hits) {
      const key = `${hit.speaker}:${hit.text.slice(0, 80)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(hit);
      if (deduped.length >= Math.max(1, Math.min(15, limit))) break;
    }

    const filterEvidence = this.memoryDb?.getHistoricalEvidenceFilter(chatId) ?? ((text: string) => text);
    return deduped.map(hit => {
      const text = filterEvidence(hit.text);
      return { ...hit, text: options.wholeUnits ? text : text.slice(0, 320) };
    });
  }

  private scoreText(haystack: string, normalizedQuery: string, queryTokens: string[]): number {
    let score = 0;
    if (haystack.includes(normalizedQuery)) {
      score += 8;
    }
    let matchedTokens = 0;
    for (const token of queryTokens) {
      if (haystack.includes(token)) {
        matchedTokens += 1;
        score += 2.5;
      }
    }
    if (queryTokens.length > 1 && matchedTokens === queryTokens.length) {
      score += 4;
    }
    return score;
  }

  /**
   * Loads today's local transcript for a group (Asia/Ho_Chi_Minh) to power Daily Digest jobs.
   */
  public async getDailyTranscriptLines(
    chatId: number,
    now: Date = new Date(),
    timeZone = "Asia/Ho_Chi_Minh",
    maxLines = 180,
  ): Promise<{ dateKey: string; lines: string[] }> {
    const local = getLocalTimeParts(now, timeZone);
    const dir = groupDir(chatId);
    const candidates = [
      `${dir}/transcript-${local.dateKey}.jsonl`,
      // Also check UTC date transcript in case messages around 00:00-07:00 VN landed in UTC previous date
      `${dir}/transcript-${now.toISOString().slice(0, 10)}.jsonl`,
    ];
    const uniqueFiles = Array.from(new Set(candidates));
    const lines: string[] = [];

    for (const rel of uniqueFiles) {
      if (!(await this.sandbox.exists(rel))) continue;
      try {
        const raw = await this.sandbox.readTextFile(rel);
        const filterEvidence = this.memoryDb?.getHistoricalEvidenceFilter(chatId) ?? ((text: string) => text);
        for (const row of raw.split(/\r?\n/)) {
          if (!row.trim()) continue;
          const entry = JSON.parse(row) as RawTranscriptEntry;
          if (!entry.content) continue;
          const ts = entry.timestamp ? new Date(entry.timestamp) : null;
          if (ts && getLocalTimeParts(ts, timeZone).dateKey !== local.dateKey) {
            continue;
          }
          const hhmm = ts ? getLocalTimeParts(ts, timeZone).timeKey : "";
          const content = filterEvidence(entry.content);
          lines.push(`[${hhmm}] ${entry.speaker ?? "Member"}: ${content.slice(0, 300)}`);
        }
      } catch {
        // Ignore malformed lines
      }
    }

    return { dateKey: local.dateKey, lines: lines.slice(-maxLines) };
  }

  /**
   * Warm-loads the most recent N conversation turns from the latest per-group `transcript-*.jsonl`
   * file so bot restarts never wipe short-term conversational memory (`chatHistories`).
   */
  public async getRecentTranscriptTurns(
    chatId: number,
    maxTurns = 10,
  ): Promise<Array<{ speaker: string; text: string }>> {
    const dir = groupDir(chatId);
    if (!(await this.sandbox.exists(dir))) return [];
    const entries = await this.sandbox.listDir(dir, { includeHidden: true });
    const latestFiles = entries
      .filter((e) => e.type === "file" && /^transcript-\d{4}-\d{2}-\d{2}\.jsonl$/.test(e.name))
      .sort((a, b) => b.name.localeCompare(a.name))
      .slice(0, 2);

    const collected: Array<{ speaker: string; text: string }> = [];
    for (const file of latestFiles.reverse()) {
      let raw: string;
      try {
        raw = await this.sandbox.readTextFile(file.relativePath);
      } catch {
        continue;
      }
      const filterEvidence = this.memoryDb?.getHistoricalEvidenceFilter(chatId) ?? ((text: string) => text);
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue;
        let parsed: RawTranscriptEntry;
        try {
          parsed = JSON.parse(line) as RawTranscriptEntry;
        } catch {
          continue;
        }
        const originalText = (parsed.content ?? "").trim();
        const text = filterEvidence(originalText);
        const speaker = (parsed.speaker ?? "Member").trim();
        if (!text || text.startsWith("/")) continue;
        collected.push({ speaker, text: text.slice(0, 600) });
      }
    }
    return collected.slice(-Math.max(1, Math.min(20, maxTurns)));
  }
}
