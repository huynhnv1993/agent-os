import path from "node:path";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { groupDirRel } from "../shared/text-vector.js";
import type {
  HistoricalGroupMediaItem,
  MtprotoMediaFilterKind,
  PaginatedGroupHistoryResult,
  PaginatedGroupMediaResult,
} from "../telegram/mtproto-observer.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import type { MediaMemoryStore } from "./media-memory.js";

export interface SyncCoverage {
  status: "partial" | "exhausted";
  scanned: number;
  fromOffsetId?: number | undefined;
  toOffsetId?: number | undefined;
  reason: "limit_or_more" | "source_exhausted" | "time_cutoff" | "download_incomplete";
}

export interface SyncStateRecord {
  chatId: number;
  oldestSyncedMsgId?: number | undefined;
  totalTranscriptSaved: number;
  totalSqliteImported: number;
  completedAll: boolean;
  coverage?: SyncCoverage | undefined;
  lastRunAt: string;
}

export interface MediaDownloadStateRecord {
  chatId: number;
  downloadedMsgIds: number[];
  pathsByMessageId?: Record<string, string> | undefined;
  coverageByFilter?: Partial<Record<MtprotoMediaFilterKind, SyncCoverage>> | undefined;
  cursorByFilter: Partial<Record<MtprotoMediaFilterKind, number>>;
  totalFilesSaved: number;
  totalBytes: number;
  lastRunAt: string;
}

export interface MtprotoHistoryClient {
  readonly isRunning: boolean;
  fetchGroupHistoryPaginated(
    chatId: number,
    options?: {
      offsetId?: number | undefined;
      hoursBack?: number | undefined;
      maxMessages?: number | undefined;
      pageDelayMs?: number | undefined;
    },
  ): Promise<PaginatedGroupHistoryResult>;
  fetchGroupMediaPaginated(
    chatId: number,
    options?: {
      mediaFilter?: MtprotoMediaFilterKind | undefined;
      offsetId?: number | undefined;
      maxItems?: number | undefined;
      pageDelayMs?: number | undefined;
    },
  ): Promise<PaginatedGroupMediaResult>;
  downloadGroupMessageMedia(
    chatId: number,
    messageId: number,
  ): Promise<{ buffer: Buffer; fileName?: string; mimeType?: string } | null>;
}

export interface GroupSyncResult {
  mode: "recent" | "all" | "resume";
  hoursBack: number | undefined;
  pagesFetched: number;
  fetched: number;
  transcriptSaved: number;
  imported: number;
  skipped: number;
  hasMore: boolean;
  oldestSyncedMsgId?: number | undefined;
  highlights: string[];
  coverage?: SyncCoverage;
}

export interface BatchMediaDownloadResult {
  mediaFilter: MtprotoMediaFilterKind;
  pagesFetched: number;
  scanned: number;
  downloaded: number;
  skippedDuplicate: number;
  skippedTooLarge: number;
  failed: number;
  totalBytes: number;
  folderRel: string;
  savedPaths: string[];
  repairedMissing?: number;
  coverage?: SyncCoverage;
  hasMore: boolean;
  nextOffsetId?: number | undefined;
}

export interface GroupSyncServiceDeps {
  sandbox: SandboxFs;
  memoryDb: GroupMemoryDb;
  getMtproto: () => MtprotoHistoryClient | null;
  maxMediaFileMb?: number | undefined;
  mediaMemory?: MediaMemoryStore | undefined;
}

function sanitizeFileSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^\.+/, "")
    .slice(0, 96);
  return cleaned || fallback;
}

function groupSlug(chatId: number): string {
  return String(chatId).replace("-", "m");
}

function txDedupKeyFromParts(timestamp: string, speaker: string, content: string): string {
  const normText = content.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 140);
  return `${timestamp.slice(0, 16)}|${speaker.toLowerCase()}|${normText}`;
}

export class GroupSyncService {
  private readonly sandbox: SandboxFs;
  private readonly memoryDb: GroupMemoryDb;
  private readonly getMtproto: () => MtprotoHistoryClient | null;
  private readonly maxMediaFileBytes: number;
  private readonly mediaMemory: MediaMemoryStore | undefined;

  constructor(deps: GroupSyncServiceDeps) {
    this.sandbox = deps.sandbox;
    this.mediaMemory = deps.mediaMemory;
    this.memoryDb = deps.memoryDb;
    this.getMtproto = deps.getMtproto;
    const maxMb = Math.max(5, Math.min(500, deps.maxMediaFileMb ?? 100));
    this.maxMediaFileBytes = maxMb * 1024 * 1024;
  }

  public async getSyncState(chatId: number): Promise<SyncStateRecord> {
    const rel = `${groupDirRel(chatId)}/SYNC_STATE.json`;
    try {
      const raw = await this.sandbox.readTextFile(rel);
      const parsed = JSON.parse(raw) as Partial<SyncStateRecord>;
      return {
        chatId,
        ...(typeof parsed.oldestSyncedMsgId === "number"
          ? { oldestSyncedMsgId: parsed.oldestSyncedMsgId }
          : {}),
        totalTranscriptSaved: Number(parsed.totalTranscriptSaved ?? 0),
        totalSqliteImported: Number(parsed.totalSqliteImported ?? 0),
        completedAll: parsed.coverage?.status === "exhausted" && Boolean(parsed.completedAll),
        coverage: parsed.coverage,
        lastRunAt: typeof parsed.lastRunAt === "string" ? parsed.lastRunAt : "",
      };
    } catch {
      return {
        chatId,
        totalTranscriptSaved: 0,
        totalSqliteImported: 0,
        completedAll: false,
        lastRunAt: "",
      };
    }
  }

  public async resetSyncState(chatId: number): Promise<void> {
    const rel = `${groupDirRel(chatId)}/SYNC_STATE.json`;
    await this.sandbox.writeTextFile(
      rel,
      `${JSON.stringify(
        {
          chatId,
          totalTranscriptSaved: 0,
          totalSqliteImported: 0,
          completedAll: false,
          lastRunAt: "",
        },
        null,
        2,
      )}\n`,
    );
  }

  private async saveSyncState(state: SyncStateRecord): Promise<void> {
    const rel = `${groupDirRel(state.chatId)}/SYNC_STATE.json`;
    await this.sandbox.writeTextFile(rel, `${JSON.stringify(state, null, 2)}\n`);
  }

  public async getMediaDownloadState(chatId: number): Promise<MediaDownloadStateRecord> {
    const rel = `${groupDirRel(chatId)}/MEDIA_DOWNLOADS.json`;
    try {
      const raw = await this.sandbox.readTextFile(rel);
      const parsed = JSON.parse(raw) as Partial<MediaDownloadStateRecord>;
      return {
        chatId,
        downloadedMsgIds: Array.isArray(parsed.downloadedMsgIds)
          ? parsed.downloadedMsgIds.filter((n): n is number => typeof n === "number")
          : [],
        pathsByMessageId: parsed.pathsByMessageId ?? {},
        coverageByFilter: parsed.coverageByFilter ?? {},
        cursorByFilter:
          parsed.cursorByFilter && typeof parsed.cursorByFilter === "object"
            ? parsed.cursorByFilter
            : {},
        totalFilesSaved: Number(parsed.totalFilesSaved ?? 0),
        totalBytes: Number(parsed.totalBytes ?? 0),
        lastRunAt: typeof parsed.lastRunAt === "string" ? parsed.lastRunAt : "",
      };
    } catch {
      return {
        chatId,
        downloadedMsgIds: [],
        cursorByFilter: {},
        totalFilesSaved: 0,
        totalBytes: 0,
        lastRunAt: "",
      };
    }
  }

  public async resetMediaDownloadState(chatId: number): Promise<void> {
    const prev = await this.getMediaDownloadState(chatId);
    await this.saveMediaDownloadState({
      chatId,
      downloadedMsgIds: prev.downloadedMsgIds,
      pathsByMessageId: prev.pathsByMessageId,
      coverageByFilter: {},
      cursorByFilter: {},
      totalFilesSaved: prev.totalFilesSaved,
      totalBytes: prev.totalBytes,
      lastRunAt: new Date().toISOString(),
    });
  }

  private async saveMediaDownloadState(state: MediaDownloadStateRecord): Promise<void> {
    const rel = `${groupDirRel(state.chatId)}/MEDIA_DOWNLOADS.json`;
    // Keep up to latest 25,000 downloaded IDs bounded
    const trimmedIds =
      state.downloadedMsgIds.length > 25_000
        ? state.downloadedMsgIds.slice(-25_000)
        : state.downloadedMsgIds;
    await this.sandbox.writeTextFile(
      rel,
      `${JSON.stringify({ ...state, downloadedMsgIds: trimmedIds,
        pathsByMessageId: Object.fromEntries(trimmedIds.flatMap(id => state.pathsByMessageId?.[id] ? [[id, state.pathsByMessageId[id]]] : [])) }, null, 2)}\n`,
    );
  }

  private async loadExistingTranscriptKeysForDate(
    chatId: number,
    dateStr: string,
  ): Promise<{ msgIds: Set<number>; fallbackKeys: Set<string> }> {
    const msgIds = new Set<number>();
    const fallbackKeys = new Set<string>();
    const rel = `${groupDirRel(chatId)}/transcript-${dateStr}.jsonl`;
    try {
      if (!(await this.sandbox.exists(rel))) {
        return { msgIds, fallbackKeys };
      }
      const raw = await this.sandbox.readTextFile(rel);
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as {
            tgMsgId?: number;
            messageId?: number;
            timestamp?: string;
            speaker?: string;
            content?: string;
          };
          const messageId = parsed.messageId ?? parsed.tgMsgId;
          if (typeof messageId === "number") msgIds.add(messageId);
          if (messageId === undefined && parsed.timestamp && parsed.speaker && parsed.content) {
            fallbackKeys.add(txDedupKeyFromParts(parsed.timestamp, parsed.speaker, parsed.content));
          }
        } catch {
          // Ignore malformed line
        }
      }
    } catch {
      // File may exceed maxTextFileBytes on massive histories; non-fatal fallback
    }
    return { msgIds, fallbackKeys };
  }

  /**
   * Synchronizes Telegram group messages via MTProto with durable cursor checkpoints:
   * - `"recent"` (default): pulls last `hoursBack` hours (supports >168h now up to 8760h)
   * - `"all"`: pulls full paginated group history from newest downward using `SYNC_STATE.json`
   * - `"resume"`: continues downward from `SYNC_STATE.json.oldestSyncedMsgId`
   * Writes EVERY message to `transcript-YYYY-MM-DD.jsonl` cleanly and indexes substantive items into SQLite.
   */
  public async syncGroupHistory(
    chatId: number,
    options?: {
      mode?: "recent" | "all" | "resume" | undefined;
      hoursBack?: number | undefined;
      limit?: number | undefined;
    },
  ): Promise<GroupSyncResult> {
    const started = performance.now();
    const mtproto = this.getMtproto();
    if (!mtproto || !mtproto.isRunning) {
      throw new Error("MTProto Observer chưa kết nối. Hãy kiểm tra MTPROTO_ENABLED=true và TELEGRAM_SESSION_STRING.");
    }

    const mode = options?.mode ?? "recent";
    const state = await this.getSyncState(chatId);
    const hoursBack =
      mode === "recent"
        ? Math.max(1, Math.min(8760, Math.round(options?.hoursBack ?? 48)))
        : undefined;
    const defaultMax = mode === "recent" ? 300 : 2_000;
    const maxMessages = Math.max(10, Math.min(10_000, Math.round(options?.limit ?? defaultMax)));
    const offsetId = mode === "resume" ? state.oldestSyncedMsgId : undefined;

    const fetchStart = performance.now();
    const pageRes = await mtproto.fetchGroupHistoryPaginated(chatId, {
      offsetId,
      hoursBack,
      maxMessages,
    });
    const fetchedAt = performance.now();

    // Dedup against SQLite interactions window
    const db = this.memoryDb.getGroupDatabase(chatId);
    const oldestCreated = pageRes.messages[0]?.createdAt;
    const existingRows = (
      oldestCreated
        ? db.prepare("SELECT question FROM interactions WHERE created_at >= ?").all(oldestCreated)
        : db.prepare("SELECT question FROM interactions ORDER BY seq DESC LIMIT 1000").all()
    ) as Array<{ question: string }>;
    const seenSqlite = new Set(
      existingRows.map((r) => r.question.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 160)),
    );

    // Group transcript appends by exact message date YYYY-MM-DD
    const txCacheByDate = new Map<string, { msgIds: Set<number>; fallbackKeys: Set<string> }>();
    const pendingLinesByDate = new Map<string, string[]>();

    let transcriptSaved = 0;
    const candidates: Array<{ userId: number; speaker: string; question: string; createdAt: string }> = [];
    const groupDir = groupDirRel(chatId);

    for (const msg of pageRes.messages) {
      const dateStr = msg.createdAt.slice(0, 10);
      let dateDedup = txCacheByDate.get(dateStr);
      if (!dateDedup) {
        dateDedup = await this.loadExistingTranscriptKeysForDate(chatId, dateStr);
        txCacheByDate.set(dateStr, dateDedup);
      }
      const fbKey = txDedupKeyFromParts(msg.createdAt, msg.senderName, msg.text);
      if (!dateDedup.msgIds.has(msg.messageId) && !dateDedup.fallbackKeys.has(fbKey)) {
        dateDedup.msgIds.add(msg.messageId);
        dateDedup.fallbackKeys.add(fbKey);
        const obsKind =
          msg.mediaKind === "photo"
            ? "photo"
            : msg.mediaKind === "video"
              ? "video"
              : msg.mediaKind === "document"
                ? "document"
                : msg.mediaKind
                  ? "other"
                  : "text";
        const entry = {
          timestamp: msg.createdAt,
          messageId: msg.messageId, topicId: msg.topicId,
          artifactRefs: msg.mediaKind ? [`telegram-media:${chatId}:${msg.messageId}`] : [],
          replyToMessageId: msg.replyToMessageId, origin: "mtproto-sync",
          chatId,
          userId: msg.senderUserId,
          speaker: msg.senderName,
          kind: obsKind,
          content: msg.text.slice(0, 2000),
        };
        const arr = pendingLinesByDate.get(dateStr) ?? [];
        arr.push(JSON.stringify(entry));
        pendingLinesByDate.set(dateStr, arr);
        transcriptSaved += 1;
      }

      if (msg.isBot || !msg.text.trim() || msg.senderUserId <= 0) continue;

      const normKey = msg.text.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 160);
      if (seenSqlite.has(normKey)) continue;
      seenSqlite.add(normKey);
      candidates.push({
        userId: msg.senderUserId,
        speaker: msg.senderName,
        question: msg.text,
        createdAt: msg.createdAt,
      });
    }

    // HybridRagIndex only retrieves kind='qa' as QA vectors. History signals
    // stay available through transcripts and FTS without unused model work.
    const preparedAt = performance.now();
    const saved = await this.memoryDb.recordHistorySignals(chatId, candidates);
    const indexedAt = performance.now();
    const imported = saved.length;
    const skipped = pageRes.messages.length - imported;
    const highlights = saved.slice(0, 8).map(row =>
      `[${row.createdAt.slice(5, 16).replace("T", " ")}] ${row.speaker}: ${row.question.slice(0, 110)}`);

    // Flush chronological transcript chunks per date cleanly
    for (const [dateStr, lines] of pendingLinesByDate.entries()) {
      if (lines.length === 0) continue;
      await this.sandbox.appendTextFile(`${groupDir}/transcript-${dateStr}.jsonl`, `${lines.join("\n")}\n`);
    }

    const coverage: SyncCoverage = {
      status: mode !== "recent" && !pageRes.hasMore && !pageRes.reachedCutoff ? "exhausted" : "partial",
      scanned: pageRes.rawScanned, fromOffsetId: offsetId, toOffsetId: pageRes.nextOffsetId,
      reason: pageRes.reachedCutoff ? "time_cutoff" : pageRes.hasMore ? "limit_or_more" : "source_exhausted",
    };
    const updatedState: SyncStateRecord = {
      chatId,
      oldestSyncedMsgId: mode === "recent" ? state.oldestSyncedMsgId : pageRes.nextOffsetId ?? state.oldestSyncedMsgId,
      totalTranscriptSaved: state.totalTranscriptSaved + transcriptSaved,
      totalSqliteImported: state.totalSqliteImported + imported,
      completedAll: mode === "recent" ? state.completedAll : coverage.status === "exhausted",
      coverage: mode === "recent" ? state.coverage : coverage,
      lastRunAt: new Date().toISOString(),
    };
    await this.saveSyncState(updatedState);
    const finished = performance.now();
    console.info("[history-sync]", JSON.stringify({
      mode, fetched: pageRes.messages.length, imported, transcriptSaved,
      stateReadMs: Math.round(fetchStart - started), telegramMs: Math.round(fetchedAt - fetchStart),
      dedupMs: Math.round(preparedAt - fetchedAt), interactionsMs: Math.round(indexedAt - preparedAt),
      transcriptAndStateMs: Math.round(finished - indexedAt), totalMs: Math.round(finished - started),
    }));

    return {
      mode,
      hoursBack,
      pagesFetched: pageRes.pagesFetched,
      fetched: pageRes.messages.length,
      transcriptSaved,
      imported,
      skipped,
      hasMore: pageRes.hasMore,
      oldestSyncedMsgId: updatedState.oldestSyncedMsgId,
      highlights,
      coverage,
    };
  }

  /**
   * Downloads historical media from a group via MTProto into `workspace/downloads/<group>/<type>/<YYYY-MM>/...`
   * with persistent resume cursor and duplicate prevention in `MEDIA_DOWNLOADS.json`.
   */
  public async downloadGroupMediaBatch(
    chatId: number,
    options?: {
      mediaFilter?: MtprotoMediaFilterKind | undefined;
      limit?: number | undefined;
      resume?: boolean | undefined;
      subDir?: string | undefined;
    },
  ): Promise<BatchMediaDownloadResult> {
    const mtproto = this.getMtproto();
    if (!mtproto || !mtproto.isRunning) {
      throw new Error("MTProto Observer chưa kết nối. Hãy kiểm tra MTPROTO_ENABLED=true và TELEGRAM_SESSION_STRING.");
    }

    const mediaFilter: MtprotoMediaFilterKind = options?.mediaFilter ?? "all";
    const limit = Math.max(1, Math.min(2_000, Math.round(options?.limit ?? 100)));
    const state = await this.getMediaDownloadState(chatId);
    const downloadedSet = new Set(state.downloadedMsgIds);
    const pathsByMessageId = { ...state.pathsByMessageId };
    let offsetId = options?.resume ? state.cursorByFilter[mediaFilter] : undefined;
    // A resume cursor must not hide files lost above that cursor. Restart a bounded scan to repair them.
    if (options?.resume) {
      for (const id of state.downloadedMsgIds) {
        const storedPath = pathsByMessageId[id];
        if (!storedPath || !await this.sandbox.exists(storedPath)) { offsetId = undefined; break; }
      }
    }

    const pageRes = await mtproto.fetchGroupMediaPaginated(chatId, {
      mediaFilter,
      offsetId,
      maxItems: limit,
    });

    const baseDirRel = options?.subDir
      ? `downloads/${sanitizeFileSegment(options.subDir, groupSlug(chatId))}`
      : `downloads/${groupSlug(chatId)}`;

    let downloaded = 0;
    let repairedMissing = 0;
    let skippedDuplicate = 0;
    let skippedTooLarge = 0;
    let failed = 0;
    let totalBytes = 0;
    const savedPaths: string[] = [];

    for (const item of pageRes.items) {
      // Index metadata even for already downloaded files; this repairs sparse indexes on normal sync.
      if (item.mediaKind === "photo" && this.mediaMemory && !this.mediaMemory.hasMessageId(chatId, item.messageId)) {
        this.mediaMemory.recordPhoto(chatId, {
          telegramFileId: `mtproto:${chatId}:${item.messageId}`, messageId: item.messageId,
          senderUserId: item.senderUserId, senderName: item.senderName,
          caption: item.caption, createdAt: item.createdAt,
        });
      }
      if (downloadedSet.has(item.messageId)) {
        const storedPath = pathsByMessageId[item.messageId];
        if (storedPath && await this.sandbox.exists(storedPath)) { skippedDuplicate += 1; continue; }
        downloadedSet.delete(item.messageId);
        repairedMissing += 1;
      }
      if (item.sizeBytes !== undefined && item.sizeBytes > this.maxMediaFileBytes) {
        skippedTooLarge += 1;
        continue;
      }

      const buf = await item.download().catch(() => null);
      if (!buf || buf.byteLength === 0) {
        failed += 1;
        continue;
      }
      if (buf.byteLength > this.maxMediaFileBytes) {
        skippedTooLarge += 1;
        continue;
      }

      const relPath = await this.saveMediaBuffer(baseDirRel, item, buf);
      downloadedSet.add(item.messageId);
      pathsByMessageId[item.messageId] = relPath;
      downloaded += 1;
      totalBytes += buf.byteLength;
      if (savedPaths.length < 30) {
        savedPaths.push(relPath);
      }
    }

    // Failed or oversized media remains an explicit gap; replay this batch on resume.
    const incomplete = failed > 0 || skippedTooLarge > 0;
    const nextCursor = incomplete ? offsetId : pageRes.nextOffsetId ?? state.cursorByFilter[mediaFilter];
    const coverage: SyncCoverage = { status: !incomplete && !pageRes.hasMore ? "exhausted" : "partial",
      scanned: pageRes.rawScanned, fromOffsetId: offsetId, toOffsetId: pageRes.nextOffsetId,
      reason: incomplete ? "download_incomplete" : pageRes.hasMore ? "limit_or_more" : "source_exhausted" };
    const cursorByFilter = { ...state.cursorByFilter };
    if (nextCursor === undefined) delete cursorByFilter[mediaFilter]; else cursorByFilter[mediaFilter] = nextCursor;
    await this.saveMediaDownloadState({
      chatId,
      downloadedMsgIds: Array.from(downloadedSet),
      pathsByMessageId,
      coverageByFilter: { ...state.coverageByFilter, [mediaFilter]: coverage },
      cursorByFilter,
      totalFilesSaved: state.totalFilesSaved + downloaded,
      totalBytes: state.totalBytes + totalBytes,
      lastRunAt: new Date().toISOString(),
    });

    return {
      mediaFilter,
      pagesFetched: pageRes.pagesFetched,
      scanned: pageRes.items.length,
      downloaded,
      skippedDuplicate,
      skippedTooLarge,
      failed,
      totalBytes,
      folderRel: baseDirRel,
      savedPaths, repairedMissing, coverage,
      hasMore: pageRes.hasMore || incomplete,
      nextOffsetId: nextCursor,
    };
  }

  private async saveMediaBuffer(
    baseDirRel: string,
    item: Pick<HistoricalGroupMediaItem, "messageId" | "mediaKind" | "fileName" | "createdAt">,
    buffer: Buffer,
  ): Promise<string> {
    const datePrefix = item.createdAt.slice(0, 10);
    const monthFolder = item.createdAt.slice(0, 7);
    const safeName = sanitizeFileSegment(path.basename(item.fileName), `${item.mediaKind}_${item.messageId}`);
    const relPath = `${baseDirRel}/${item.mediaKind}/${monthFolder}/${datePrefix}_msg${item.messageId}_${safeName}`;
    await this.sandbox.writeBinaryFile(relPath, buffer, this.maxMediaFileBytes);
    return relPath;
  }

  /**
   * Saves a single media buffer directly (e.g. from replied message Bot API or MTProto fallback).
   */
  public async saveSingleDownloadedMedia(input: {
    chatId: number;
    messageId: number;
    mediaKind: HistoricalGroupMediaItem["mediaKind"];
    fileName: string;
    buffer: Buffer;
    subDir?: string | undefined;
    createdAt?: string | undefined;
  }): Promise<{ relativePath: string; bytes: number }> {
    const baseDirRel = input.subDir
      ? `downloads/${sanitizeFileSegment(input.subDir, groupSlug(input.chatId))}`
      : `downloads/${groupSlug(input.chatId)}`;
    const createdAt = input.createdAt ?? new Date().toISOString();
    const relPath = await this.saveMediaBuffer(
      baseDirRel,
      {
        messageId: input.messageId,
        mediaKind: input.mediaKind,
        fileName: input.fileName,
        createdAt,
      },
      input.buffer,
    );

    const state = await this.getMediaDownloadState(input.chatId);
    const downloadedSet = new Set(state.downloadedMsgIds);
    downloadedSet.add(input.messageId);
    await this.saveMediaDownloadState({
      chatId: input.chatId,
      downloadedMsgIds: Array.from(downloadedSet),
      pathsByMessageId: { ...state.pathsByMessageId, [input.messageId]: relPath },
      coverageByFilter: state.coverageByFilter,
      cursorByFilter: state.cursorByFilter,
      totalFilesSaved: state.totalFilesSaved + 1,
      totalBytes: state.totalBytes + input.buffer.byteLength,
      lastRunAt: new Date().toISOString(),
    });

    return { relativePath: relPath, bytes: input.buffer.byteLength };
  }
}
