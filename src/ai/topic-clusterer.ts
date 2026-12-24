import { cosineSimilarityNormalized } from "../storage/group-memory-db.js";
import type { TextEmbedder } from "./local-embedder.js";

export interface TopicMessageInput {
  timestamp: string;
  speaker: string;
  text: string;
}

export interface TopicThread {
  index: number;
  startTime: string;
  endTime: string;
  messageCount: number;
  participants: string[];
  messages: TopicMessageInput[];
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

function parseTimestampMs(ts: string): number | null {
  if (!ts) return null;
  if (/^\d{2}:\d{2}$/.test(ts)) {
    const [h, m] = ts.split(":").map(Number);
    if (h !== undefined && m !== undefined) return (h * 60 + m) * 60_000;
  }
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Zero-LLM Semantic Topic Threading:
 * Groups interleaved group chat messages into coherent topical threads using local 384d
 * sentence embeddings (online greedy centroid cosine clustering, <15ms for 150 msgs).
 * Gracefully falls back to time-gap segmentation when the local embedder is unavailable.
 */
export async function clusterMessagesIntoThreads(
  messages: TopicMessageInput[],
  embedder?: TextEmbedder,
  options?: {
    similarityThreshold?: number | undefined;
    maxTimeGapMinutes?: number | undefined;
    maxThreads?: number | undefined;
  },
): Promise<TopicThread[]> {
  if (messages.length === 0) return [];

  const similarityThreshold = options?.similarityThreshold ?? 0.5;
  const maxTimeGapMs = (options?.maxTimeGapMinutes ?? 20) * 60_000;
  const maxThreads = Math.max(1, Math.min(12, options?.maxThreads ?? 8));

  interface ActiveCluster {
    centroid: Float32Array | null;
    messages: TopicMessageInput[];
    lastMs: number | null;
  }

  const clusters: ActiveCluster[] = [];
  const useVectors = Boolean(embedder && embedder.isReady);

  for (const msg of messages) {
    const msgMs = parseTimestampMs(msg.timestamp);
    const vec = useVectors && embedder ? await embedder.embed(msg.text.slice(0, 320)) : null;

    if (vec && clusters.length > 0) {
      let bestIdx = -1;
      let bestSim = -1;
      for (let i = 0; i < clusters.length; i += 1) {
        const c = clusters[i]!;
        if (!c.centroid) continue;
        const sim = cosineSimilarityNormalized(vec, c.centroid);
        if (sim > bestSim) {
          bestSim = sim;
          bestIdx = i;
        }
      }

      if (bestIdx >= 0 && bestSim >= similarityThreshold) {
        const target = clusters[bestIdx]!;
        target.centroid = updateCentroid(target.centroid!, vec, target.messages.length);
        target.messages.push(msg);
        target.lastMs = msgMs ?? target.lastMs;
        continue;
      }

      if (clusters.length < maxThreads) {
        clusters.push({ centroid: vec, messages: [msg], lastMs: msgMs });
        continue;
      }

      // Cap reached: attach to best matching cluster
      const fallbackIdx = bestIdx >= 0 ? bestIdx : clusters.length - 1;
      const target = clusters[fallbackIdx]!;
      target.centroid = target.centroid
        ? updateCentroid(target.centroid, vec, target.messages.length)
        : vec;
      target.messages.push(msg);
      target.lastMs = msgMs ?? target.lastMs;
    } else {
      // Pure time-gap fallback (when embedder is warming up / disabled)
      const last = clusters[clusters.length - 1];
      const withinTimeWindow =
        last &&
        (last.lastMs === null ||
          msgMs === null ||
          Math.abs(msgMs - last.lastMs) <= maxTimeGapMs);
      if (last && withinTimeWindow) {
        last.messages.push(msg);
        last.lastMs = msgMs ?? last.lastMs;
      } else {
        clusters.push({ centroid: vec, messages: [msg], lastMs: msgMs });
      }
    }
  }

  return clusters.map((c, idx): TopicThread => {
    const participants = Array.from(new Set(c.messages.map((m) => m.speaker))).slice(0, 8);
    return {
      index: idx + 1,
      startTime: c.messages[0]?.timestamp ?? "",
      endTime: c.messages[c.messages.length - 1]?.timestamp ?? "",
      messageCount: c.messages.length,
      participants,
      messages: c.messages,
    };
  });
}

export function formatThreadsForPrompt(threads: TopicThread[], maxChars = 6000): string {
  if (threads.length === 0) return "(Không có tin nhắn)";
  const blocks: string[] = [];
  for (const th of threads) {
    const timeSpan =
      th.startTime && th.endTime && th.startTime !== th.endTime
        ? `${th.startTime}–${th.endTime}`
        : th.startTime || "gần đây";
    const header = `--- Cụm chủ đề #${th.index} (${timeSpan} | ${th.messageCount} tin | ${th.participants.join(", ")}) ---`;
    const body = th.messages
      .map((m) => `[${m.timestamp}] ${m.speaker}: ${m.text.slice(0, 220)}`)
      .join("\n");
    blocks.push(`${header}\n${body}`);
  }
  const joined = blocks.join("\n\n");
  return joined.length > maxChars ? `${joined.slice(0, maxChars - 20)}\n...(đã cắt bớt)` : joined;
}
