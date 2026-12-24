import { cosineSimilarityNormalized } from "../storage/group-memory-db.js";
import type { TextEmbedder } from "./local-embedder.js";
import type { DetectedFaceEmbedding } from "./local-face-id.js";
import type { ChatTurn } from "./prompt-builder.js";

export interface ThreadTurn {
  topicId?: number | undefined;
  messageId?: number | undefined;
  userId: number;
  speaker: string;
  text: string;
  timestampMs: number;
}

export interface ThreadPhotoAnchor {
  fileId: string;
  messageId?: number | undefined;
  senderId: number;
  senderName: string;
  caption?: string | undefined;
  timestampMs: number;
  savedRelativePath?: string | undefined;
  detectedFaces?: DetectedFaceEmbedding[] | undefined;
}

export interface ActiveThread {
  id: string;
  topicId: number;
  titleHint: string;
  participants: Set<string>;
  participantIds: Set<number>;
  turns: ThreadTurn[];
  centroid: Float32Array | null;
  lastActivityMs: number;
  recentPhoto?: ThreadPhotoAnchor | undefined;
}

export interface IngestThreadMessageInput {
  chatId: number;
  topicId?: number | undefined;
  messageId?: number | undefined;
  replyToMessageId?: number | undefined;
  userId: number;
  speaker: string;
  text: string;
  photoFileId?: string | undefined;
  photoCaption?: string | undefined;
  isBot?: boolean | undefined;
  nowMs?: number | undefined;
}

export interface ThreadContextView {
  activeThreadId: string | null;
  activeThreadTurns: ChatTurn[];
  parallelThreadsSummary: string | undefined;
  activeThreadCount: number;
}

export interface GroupThreadTrackerOptions {
  maxActiveThreads?: number | undefined;
  threadTtlMs?: number | undefined;
  maxTurnsPerThread?: number | undefined;
  maxMsgIndexPerGroup?: number | undefined;
  similarityThreshold?: number | undefined;
}

const DEFAULT_MAX_ACTIVE_THREADS = 5;
const DEFAULT_THREAD_TTL_MS = 20 * 60_000; // 20 minutes
const DEFAULT_MAX_TURNS_PER_THREAD = 8;
const DEFAULT_MAX_MSG_INDEX = 120;
const DEFAULT_SIMILARITY_THRESHOLD = 0.56;
const MIN_VECTOR_TEXT_LEN = 18;

interface GroupThreadState {
  threads: ActiveThread[];
  msgToThread: Map<number, string>;
  seq: number;
}

function normalizeVector(vec: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < vec.length; i += 1) norm += vec[i]! * vec[i]!;
  norm = Math.sqrt(norm);
  if (!norm) return vec;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i += 1) out[i] = vec[i]! / norm;
  return out;
}

function updateCentroid(centroid: Float32Array, next: Float32Array, prevCount: number): Float32Array {
  const sum = new Float32Array(centroid.length);
  for (let i = 0; i < centroid.length; i += 1) {
    sum[i] = centroid[i]! * prevCount + next[i]!;
  }
  return normalizeVector(sum);
}

/**
 * Zero-LLM Disentangled Working Memory for Multi-Thread Group Chats (0–10ms local):
 * Separates interleaved group messages into up to 5 concurrent active threads (TTL 20m) using:
 * 1. Exact Telegram `reply_to_message_id` graph lookup (`0ms`, 100% deterministic)
 * 2. Online local 384d sentence-embedding centroid matching (`~8ms` CPU when embedder is ready)
 * 3. Short-turn / recent-participant recency heuristic (`0ms` fallback for "đúng rồi", "ok em", etc.)
 */
export class GroupThreadTracker {
  private readonly embedder: TextEmbedder | undefined;
  private readonly maxActiveThreads: number;
  private readonly threadTtlMs: number;
  private readonly maxTurnsPerThread: number;
  private readonly maxMsgIndexPerGroup: number;
  private readonly similarityThreshold: number;
  private readonly groups = new Map<number, GroupThreadState>();

  constructor(embedder?: TextEmbedder, options: GroupThreadTrackerOptions = {}) {
    this.embedder = embedder;
    this.maxActiveThreads = Math.max(2, Math.min(10, options.maxActiveThreads ?? DEFAULT_MAX_ACTIVE_THREADS));
    this.threadTtlMs = Math.max(60_000, options.threadTtlMs ?? DEFAULT_THREAD_TTL_MS);
    this.maxTurnsPerThread = Math.max(4, Math.min(16, options.maxTurnsPerThread ?? DEFAULT_MAX_TURNS_PER_THREAD));
    this.maxMsgIndexPerGroup = Math.max(40, options.maxMsgIndexPerGroup ?? DEFAULT_MAX_MSG_INDEX);
    this.similarityThreshold = options.similarityThreshold ?? DEFAULT_SIMILARITY_THRESHOLD;
  }

  private getState(chatId: number): GroupThreadState {
    let st = this.groups.get(chatId);
    if (!st) {
      st = { threads: [], msgToThread: new Map(), seq: 0 };
      this.groups.set(chatId, st);
    }
    return st;
  }

  private pruneExpired(st: GroupThreadState, nowMs: number): void {
    const cutoff = nowMs - this.threadTtlMs;
    const aliveIds = new Set<string>();
    st.threads = st.threads.filter((t) => {
      if (t.lastActivityMs >= cutoff) {
        aliveIds.add(t.id);
        return true;
      }
      return false;
    });
    for (const [msgId, threadId] of st.msgToThread) {
      if (!aliveIds.has(threadId)) {
        st.msgToThread.delete(msgId);
      }
    }
  }

  private indexMessageId(st: GroupThreadState, messageId: number | undefined, threadId: string): void {
    if (messageId === undefined || !Number.isFinite(messageId)) return;
    st.msgToThread.set(messageId, threadId);
    if (st.msgToThread.size > this.maxMsgIndexPerGroup) {
      const oldestKey = st.msgToThread.keys().next().value;
      if (oldestKey !== undefined) {
        st.msgToThread.delete(oldestKey);
      }
    }
  }

  private createThread(
    st: GroupThreadState,
    turn: ThreadTurn,
    vec: Float32Array | null,
    photoAnchor?: ThreadPhotoAnchor,
  ): ActiveThread {
    st.seq += 1;
    const thread: ActiveThread = {
      id: `t${st.seq}`,
      topicId: turn.topicId ?? 0,
      titleHint: turn.text.replace(/\s+/g, " ").trim().slice(0, 80),
      participants: new Set([turn.speaker]),
      participantIds: new Set(turn.userId > 0 ? [turn.userId] : []),
      turns: [turn],
      centroid: vec,
      lastActivityMs: turn.timestampMs,
      ...(photoAnchor ? { recentPhoto: photoAnchor } : {}),
    };
    st.threads.push(thread);
    if (st.threads.length > this.maxActiveThreads) {
      // Evict least-recently-active thread
      let oldestIdx = 0;
      for (let i = 1; i < st.threads.length - 1; i += 1) {
        if (st.threads[i]!.lastActivityMs < st.threads[oldestIdx]!.lastActivityMs) {
          oldestIdx = i;
        }
      }
      const [evicted] = st.threads.splice(oldestIdx, 1);
      if (evicted) {
        for (const [mid, tid] of st.msgToThread) {
          if (tid === evicted.id) st.msgToThread.delete(mid);
        }
      }
    }
    this.indexMessageId(st, turn.messageId, thread.id);
    return thread;
  }

  private appendToThread(
    st: GroupThreadState,
    thread: ActiveThread,
    turn: ThreadTurn,
    vec: Float32Array | null,
    photoAnchor?: ThreadPhotoAnchor,
  ): ActiveThread {
    if (vec) {
      thread.centroid = thread.centroid
        ? updateCentroid(thread.centroid, vec, Math.min(thread.turns.length, 6))
        : vec;
    }
    thread.participants.add(turn.speaker);
    if (turn.userId > 0) {
      thread.participantIds.add(turn.userId);
    }
    thread.turns.push(turn);
    if (thread.turns.length > this.maxTurnsPerThread) {
      thread.turns.splice(0, thread.turns.length - this.maxTurnsPerThread);
    }
    thread.lastActivityMs = turn.timestampMs;
    if (photoAnchor) {
      thread.recentPhoto = photoAnchor;
    }
    this.indexMessageId(st, turn.messageId, thread.id);
    return thread;
  }

  /**
   * Ingests a group message into the appropriate active thread and returns the resolved `threadId`.
   */
  public async ingestMessage(input: IngestThreadMessageInput): Promise<string | null> {
    const cleanText = input.text.trim();
    if (!cleanText && !input.photoFileId) return null;

    const nowMs = input.nowMs ?? Date.now();
    const st = this.getState(input.chatId);
    this.pruneExpired(st, nowMs);

    const effectiveText = cleanText || "[Đã gửi 1 ảnh]";
    const topicId = input.topicId ?? 0;
    const topicThreads = st.threads.filter(t => t.topicId === topicId);
    const photoAnchor: ThreadPhotoAnchor | undefined = input.photoFileId
      ? {
          fileId: input.photoFileId,
          ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
          senderId: input.userId,
          senderName: input.speaker,
          ...(input.photoCaption ? { caption: input.photoCaption.slice(0, 240) } : {}),
          timestampMs: nowMs,
        }
      : undefined;

    const turn: ThreadTurn = {
      topicId,
      ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
      userId: input.userId,
      speaker: input.speaker,
      text: effectiveText.length <= 4_000 ? effectiveText : "[Tin dài bị bỏ khỏi working context; cần mở lại nguồn]",
      timestampMs: nowMs,
    };

    // Tier 1 (0ms, 100% deterministic): Exact Telegram Reply-to Graph
    if (input.replyToMessageId !== undefined) {
      const parentThreadId = st.msgToThread.get(input.replyToMessageId);
      if (parentThreadId) {
        const parentThread = topicThreads.find((t) => t.id === parentThreadId);
        if (parentThread) {
          const vec =
            effectiveText.length >= MIN_VECTOR_TEXT_LEN && this.embedder?.isReady
              ? await this.embedder.embed(effectiveText.slice(0, 280)).catch(() => null)
              : null;
          this.appendToThread(st, parentThread, turn, vec, photoAnchor);
          return parentThread.id;
        }
      }
    }

    // Compute local 384d embedding only when message is substantial enough & embedder is warm
    const vec =
      effectiveText.length >= MIN_VECTOR_TEXT_LEN && this.embedder?.isReady
        ? await this.embedder.embed(effectiveText.slice(0, 280)).catch(() => null)
        : null;

    // Tier 2 (~8ms CPU): Online Centroid Similarity Matching across active threads
    if (vec && topicThreads.length > 0) {
      let bestThread: ActiveThread | null = null;
      let bestScore = -1;

      for (const thread of topicThreads) {
        if (!thread.centroid) continue;
        let sim = cosineSimilarityNormalized(vec, thread.centroid);
        // Mild recency + same-participant affinity bonus (+0.06 within 3 minutes)
        const ageMs = nowMs - thread.lastActivityMs;
        if (ageMs <= 3 * 60_000 && input.userId > 0 && thread.participantIds.has(input.userId)) {
          sim += 0.06;
        }
        if (sim > bestScore) {
          bestScore = sim;
          bestThread = thread;
        }
      }

      if (bestThread && bestScore >= this.similarityThreshold) {
        this.appendToThread(st, bestThread, turn, vec, photoAnchor);
        return bestThread.id;
      }

      // Clearly a distinct new topic -> spawn a fresh active thread
      return this.createThread(st, turn, vec, photoAnchor).id;
    }

    // Tier 3 (0ms fallback for short turns like "đúng rồi", "ok em" or while embedder warms up)
    if (topicThreads.length > 0) {
      // 3a. Attach to the most recent thread this user participated in within 3 minutes
      if (input.userId > 0) {
        let userRecent: ActiveThread | null = null;
        for (const t of topicThreads) {
          if (
            t.participantIds.has(input.userId) &&
            nowMs - t.lastActivityMs <= 3 * 60_000 &&
            (!userRecent || t.lastActivityMs > userRecent.lastActivityMs)
          ) {
            userRecent = t;
          }
        }
        if (userRecent) {
          this.appendToThread(st, userRecent, turn, vec, photoAnchor);
          return userRecent.id;
        }
      }

      // Without an exact reply or semantic match, a different speaker starts a thread.
    }

    return this.createThread(st, turn, vec, photoAnchor).id;
  }

  /**
   * Synchronously records a bot reply into a known thread (or latest thread) and indexes its Telegram messageId.
   */
  public recordBotTurn(
    chatId: number,
    botSpeaker: string,
    text: string,
    options?: {
      topicId?: number | undefined;
      threadId?: string | null | undefined;
      messageId?: number | undefined;
      replyToMessageId?: number | undefined;
      nowMs?: number | undefined;
    },
  ): string | null {
    const cleanText = text.trim();
    if (!cleanText) return null;
    const nowMs = options?.nowMs ?? Date.now();
    const st = this.getState(chatId);
    this.pruneExpired(st, nowMs);

    const targetId =
      options?.threadId ??
      (options?.replyToMessageId !== undefined ? st.msgToThread.get(options.replyToMessageId) : undefined);

    const topicThreads = st.threads.filter(t => t.topicId === (options?.topicId ?? 0));
    let target = targetId ? topicThreads.find((t) => t.id === targetId) : undefined;
    if (!target && !targetId && options?.replyToMessageId === undefined && topicThreads.length > 0) {
      target = topicThreads.reduce((a, b) => (a.lastActivityMs >= b.lastActivityMs ? a : b));
    }

    const turn: ThreadTurn = {
      topicId: options?.topicId ?? 0,
      ...(options?.messageId !== undefined ? { messageId: options.messageId } : {}),
      userId: 0,
      speaker: botSpeaker,
      text: cleanText.length <= 4_000 ? cleanText : "[Tin dài bị bỏ khỏi working context; cần mở lại nguồn]",
      timestampMs: nowMs,
    };

    if (!target) {
      return this.createThread(st, turn, null).id;
    }
    this.appendToThread(st, target, turn, null);
    return target.id;
  }

  /**
   * Builds a disentangled prompt view separating the CURRENT active thread turns
   * from concise 1-line peripheral summaries of parallel threads running in the same group.
   */
  public buildContextView(
    chatId: number,
    options?: {
      topicId?: number | undefined;
      activeThreadId?: string | null | undefined;
      replyToMessageId?: number | undefined;
      speakerUserId?: number | undefined;
      budget?: "lite" | "standard" | "full" | undefined;
      nowMs?: number | undefined;
    },
  ): ThreadContextView {
    const nowMs = options?.nowMs ?? Date.now();
    const st = this.getState(chatId);
    this.pruneExpired(st, nowMs);

    const topicThreads = st.threads.filter(t => t.topicId === (options?.topicId ?? 0));
    if (topicThreads.length === 0) {
      return {
        activeThreadId: null,
        activeThreadTurns: [],
        parallelThreadsSummary: undefined,
        activeThreadCount: 0,
      };
    }

    const resolvedId =
      options?.activeThreadId ??
      (options?.replyToMessageId !== undefined ? st.msgToThread.get(options.replyToMessageId) : undefined);

    let active = resolvedId ? topicThreads.find((t) => t.id === resolvedId) : undefined;
    if (!active && (options?.activeThreadId || options?.replyToMessageId !== undefined)) {
      return { activeThreadId: null, activeThreadTurns: [], parallelThreadsSummary: undefined, activeThreadCount: topicThreads.length };
    }
    if (!active && options?.speakerUserId) {
      const byUser = topicThreads
        .filter((t) => t.participantIds.has(options.speakerUserId!))
        .sort((a, b) => b.lastActivityMs - a.lastActivityMs);
      active = byUser[0];
    }
    if (!active) {
      if (options?.speakerUserId) return { activeThreadId: null, activeThreadTurns: [], parallelThreadsSummary: undefined, activeThreadCount: topicThreads.length };
      active = [...topicThreads].sort((a, b) => b.lastActivityMs - a.lastActivityMs)[0]!;
    }

    const maxTurns = options?.budget === "lite" ? 5 : 8;
    const activeThreadTurns: ChatTurn[] = active.turns.slice(-maxTurns).map((t) => ({
      chatId, topicId: active!.topicId, threadId: active!.id, userId: t.userId,
      messageId: t.messageId, timestampMs: t.timestampMs, origin: "live",
      speaker: t.speaker,
      text: t.text,
    }));

    let parallelThreadsSummary: string | undefined;
    if (options?.budget !== "lite") {
      const others = topicThreads
        .filter((t) => t.id !== active!.id)
        .sort((a, b) => b.lastActivityMs - a.lastActivityMs)
        .slice(0, 3);
      if (others.length > 0) {
        parallelThreadsSummary = others
          .map((t, idx) => {
            const who = Array.from(t.participants).slice(0, 3).join(", ");
            const last = t.turns[t.turns.length - 1];
            const snippet = last ? `${last.speaker}: ${last.text.replace(/\s+/g, " ").slice(0, 110)}` : t.titleHint;
            return `• [Mạch song song #${idx + 1} (${who})]: ${snippet}`;
          })
          .join("\n");
      }
    }

    return {
      activeThreadId: active.id,
      activeThreadTurns,
      parallelThreadsSummary,
      activeThreadCount: topicThreads.length,
    };
  }

  /**
   * Resolves a fresh recent photo anchored to the active thread (ADR-2 Visual Working Memory),
   * preventing cross-thread photo bleed while allowing natural split-turn follow-ups without Reply.
   */
  public resolveRecentPhoto(
    chatId: number,
    options: {
      topicId?: number | undefined;
      activeThreadId?: string | null | undefined;
      messageId?: number | undefined;
      replyToMessageId?: number | undefined;
      speakerUserId?: number | undefined;
      maxAgeMs?: number | undefined;
      nowMs?: number | undefined;
    } = {},
  ): ThreadPhotoAnchor | null {
    const nowMs = options.nowMs ?? Date.now();
    const maxAgeMs = options.maxAgeMs ?? 10 * 60_000;
    const st = this.groups.get(chatId);
    if (!st) return null;
    this.pruneExpired(st, nowMs);

    const topicThreads = st.threads.filter(t => t.topicId === (options.topicId ?? 0));
    const isFresh = (photo: ThreadPhotoAnchor | undefined, limitMs = maxAgeMs): photo is ThreadPhotoAnchor =>
      Boolean(photo && nowMs - photo.timestampMs <= limitMs);

    // 1. Exact thread match (by activeThreadId, replyToMessageId, or messageId)
    const exactTid =
      options.activeThreadId ??
      (options.replyToMessageId !== undefined ? st.msgToThread.get(options.replyToMessageId) : undefined) ??
      (options.messageId !== undefined ? st.msgToThread.get(options.messageId) : undefined);
    if (exactTid) {
      const exactThread = topicThreads.find((t) => t.id === exactTid);
      if (isFresh(exactThread?.recentPhoto)) {
        return exactThread.recentPhoto;
      }
    }

    // 2. Same speaker's most recent photo within 5 minutes (even if split across a new semantic thread)
    if (options.speakerUserId && options.speakerUserId > 0) {
      let bestSelf: ThreadPhotoAnchor | null = null;
      for (const t of topicThreads) {
        if (
          isFresh(t.recentPhoto, Math.min(maxAgeMs, 5 * 60_000)) &&
          t.recentPhoto.senderId === options.speakerUserId &&
          (!bestSelf || t.recentPhoto.timestampMs > bestSelf.timestampMs)
        ) {
          bestSelf = t.recentPhoto;
        }
      }
      if (bestSelf) return bestSelf;
    }

    // 3. Most recent group photo within 5 minutes (e.g. Member B / Admin reviews or follows up on Member A's diagram)
    let bestGroup: ThreadPhotoAnchor | null = null;
    for (const t of topicThreads) {
      if (
        isFresh(t.recentPhoto, Math.min(maxAgeMs, 5 * 60_000)) &&
        (!bestGroup || t.recentPhoto.timestampMs > bestGroup.timestampMs)
      ) {
        bestGroup = t.recentPhoto;
      }
    }
    return bestGroup;
  }

  /**
   * Attaches cached sandbox file path and extracted biometric face embeddings onto
   * a matching `ThreadPhotoAnchor` (by Telegram `fileId`) so follow-up questions on
   * the same photo skip redundant Telegram re-downloads and ~10s ResNet100 re-runs.
   */
  public updateRecentPhotoCache(
    chatId: number,
    fileId: string,
    patch: {
      savedRelativePath?: string | undefined;
      detectedFaces?: DetectedFaceEmbedding[] | undefined;
    },
  ): void {
    const st = this.groups.get(chatId);
    if (!st) return;
    for (const t of st.threads) {
      if (t.recentPhoto && t.recentPhoto.fileId === fileId) {
        if (patch.savedRelativePath) {
          t.recentPhoto.savedRelativePath = patch.savedRelativePath;
        }
        if (patch.detectedFaces) {
          t.recentPhoto.detectedFaces = patch.detectedFaces;
        }
      }
    }
  }

  public clearGroup(chatId: number): void {
    this.groups.delete(chatId);
  }
}
