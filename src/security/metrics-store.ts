import type { SandboxFs } from "../security/sandbox-fs.js";
import type { MediaExecutionEvidence } from "../ai/media-request.js";
import type { EgressSanitizer } from "./egress-sanitizer.js";
import { timingPercentiles, type TurnPhase, type TurnTimingSample } from "./turn-timing.js";

export interface TurnStageTimings {
  preFetchMs?: number | undefined;
  ragMs?: number | undefined;
  llmMs?: number | undefined;
  toolMs?: number | undefined;
  preFlightMs?: number | undefined;
}

export interface TurnTraceSample {
  timestamp: string;
  chatId: number;
  provider: string;
  durationMs: number;
  reactSteps: number;
  tools: string[];
  toolResults?: Array<{ tool: string; status: "success" | "partial" | "failed" | "denied" | "unknown" }>;
  mediaResults?: MediaExecutionEvidence[];
  ok: boolean;
  failover?: boolean | undefined;
  error?: string | undefined;
  stageTimings?: TurnStageTimings | undefined;
}

interface GroupMetricBucket {
  totalTurns: number;
  errors: number;
  failovers: number;
  latenciesMs: number[];
  toolCounts: Record<string, number>;
  providerCounts: Record<string, number>;
  lastError?: string | undefined;
  lastTurnAt?: string | undefined;
}

const MAX_LATENCY_SAMPLES = 100;
const MAX_RECENT_TRACES = 30;
const MAX_RECENT_SOFT_ERRORS = 20;
const METRICS_FILE = ".bot/metrics.json";

export interface SoftErrorRecord {
  timestamp: string;
  subsystem: string;
  message: string;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function emptyBucket(): GroupMetricBucket {
  return {
    totalTurns: 0,
    errors: 0,
    failovers: 0,
    latenciesMs: [],
    toolCounts: {},
    providerCounts: {},
  };
}

interface RagMetricBucket {
  queries: number;
  skipped: number;
  hits: number;
  bm25Hits: number;
  vectorHits: number;
  rewritten: number;
  latenciesMs: number[];
  budgetCounts: Record<"lite" | "standard" | "full", number>;
  promptTokens: number[];
}

function emptyRagBucket(): RagMetricBucket {
  return {
    queries: 0,
    skipped: 0,
    hits: 0,
    bm25Hits: 0,
    vectorHits: 0,
    rewritten: 0,
    latenciesMs: [],
    budgetCounts: { lite: 0, standard: 0, full: 0 },
    promptTokens: [],
  };
}

export class MetricsStore {
  private readonly sandbox: SandboxFs | undefined;
  private readonly sanitizer: EgressSanitizer | undefined;
  private readonly startedAt = Date.now();
  private readonly globalBucket: GroupMetricBucket = emptyBucket();
  private readonly byChat = new Map<number, GroupMetricBucket>();
  private readonly globalRag: RagMetricBucket = emptyRagBucket();
  private readonly ragByChat = new Map<number, RagMetricBucket>();
  private readonly recentTraces: TurnTraceSample[] = [];
  // A separate process-local window: do not change the persisted metrics snapshot shape.
  private readonly turnTimings: TurnTimingSample[] = [];
  private readonly softErrorCounts = new Map<string, number>();
  private readonly recentSoftErrors: SoftErrorRecord[] = [];
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(sandbox?: SandboxFs, sanitizer?: EgressSanitizer) {
    this.sandbox = sandbox;
    this.sanitizer = sanitizer;
  }

  private applyToBucket(bucket: GroupMetricBucket, sample: TurnTraceSample): void {
    bucket.totalTurns += 1;
    bucket.lastTurnAt = sample.timestamp;
    if (!sample.ok) {
      bucket.errors += 1;
      const cleanErr = sample.error
        ? this.sanitizer
          ? this.sanitizer.sanitize(sample.error, { stripInternalBotPaths: true })
          : sample.error
        : undefined;
      bucket.lastError = cleanErr?.slice(0, 200);
    }
    if (sample.failover) {
      bucket.failovers += 1;
    }
    bucket.latenciesMs.push(Math.max(0, Math.round(sample.durationMs)));
    if (bucket.latenciesMs.length > MAX_LATENCY_SAMPLES) {
      bucket.latenciesMs.splice(0, bucket.latenciesMs.length - MAX_LATENCY_SAMPLES);
    }
    bucket.providerCounts[sample.provider] = (bucket.providerCounts[sample.provider] ?? 0) + 1;
    for (const tool of sample.tools) {
      bucket.toolCounts[tool] = (bucket.toolCounts[tool] ?? 0) + 1;
    }
  }

  public recordTurn(sample: Omit<TurnTraceSample, "timestamp">): void {
    const full: TurnTraceSample = {
      timestamp: new Date().toISOString(),
      ...sample,
    };

    this.applyToBucket(this.globalBucket, full);
    const chatBucket = this.byChat.get(sample.chatId) ?? emptyBucket();
    this.applyToBucket(chatBucket, full);
    this.byChat.set(sample.chatId, chatBucket);

    this.recentTraces.push(full);
    if (this.recentTraces.length > MAX_RECENT_TRACES) {
      this.recentTraces.splice(0, this.recentTraces.length - MAX_RECENT_TRACES);
    }

    this.schedulePersist();
  }

  public recordTurnTiming(sample: TurnTimingSample): void {
    if (!Number.isFinite(sample.totalMs) || sample.totalMs < 0) return;
    this.turnTimings.push({ ...sample, phaseMs: { ...sample.phaseMs } });
    if (this.turnTimings.length > MAX_LATENCY_SAMPLES) this.turnTimings.shift();
  }

  public getTurnTimingStats(chatId?: number) {
    const samples = this.turnTimings.filter(sample => chatId === undefined || sample.chatId === chatId);
    const phases = [...new Set(samples.flatMap(sample => Object.keys(sample.phaseMs) as TurnPhase[]))];
    return {
      window: "process_local_last_100" as const,
      total: timingPercentiles(samples.map(sample => sample.totalMs)),
      failures: samples.filter(sample => !sample.ok).length,
      phases: Object.fromEntries(phases.map(phase => [phase, timingPercentiles(samples.flatMap(sample =>
        sample.phaseMs[phase] === undefined ? [] : [sample.phaseMs[phase]!]))])) as Partial<Record<TurnPhase, ReturnType<typeof timingPercentiles>>>,
    };
  }

  /**
   * Records a sanitized non-fatal subsystem error so background/optional failures
   * are observable via `/health` instead of vanishing in empty `catch {}` blocks.
   */
  public recordSoftError(subsystem: string, err: unknown): void {
    const cleanSub = subsystem.trim().slice(0, 48) || "unknown";
    this.softErrorCounts.set(cleanSub, (this.softErrorCounts.get(cleanSub) ?? 0) + 1);
    const rawMsg = err instanceof Error ? err.message : String(err ?? "unknown");
    const safeMsg = (
      this.sanitizer ? this.sanitizer.sanitize(rawMsg, { stripInternalBotPaths: true }) : rawMsg
    ).slice(0, 180);
    this.recentSoftErrors.push({
      timestamp: new Date().toISOString(),
      subsystem: cleanSub,
      message: safeMsg,
    });
    if (this.recentSoftErrors.length > MAX_RECENT_SOFT_ERRORS) {
      this.recentSoftErrors.splice(0, this.recentSoftErrors.length - MAX_RECENT_SOFT_ERRORS);
    }
  }

  public getSoftErrorStats(): {
    total: number;
    bySubsystem: Array<[string, number]>;
    recent: SoftErrorRecord[];
  } {
    let total = 0;
    for (const c of this.softErrorCounts.values()) total += c;
    const bySubsystem = Array.from(this.softErrorCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    return {
      total,
      bySubsystem,
      recent: this.recentSoftErrors.slice(-5),
    };
  }

  public recordRagQuery(sample: {
    chatId: number;
    durationMs: number;
    hitCount: number;
    hadBm25: boolean;
    hadVector: boolean;
    rewritten: boolean;
    skipped?: boolean | undefined;
    budgetLevel?: "lite" | "standard" | "full" | undefined;
    estimatedPromptTokens?: number | undefined;
  }): void {
    const apply = (b: RagMetricBucket): void => {
      if (sample.skipped) {
        b.skipped += 1;
      } else {
        b.queries += 1;
        if (sample.hitCount > 0) b.hits += 1;
        if (sample.hadBm25) b.bm25Hits += 1;
        if (sample.hadVector) b.vectorHits += 1;
        if (sample.rewritten) b.rewritten += 1;
        b.latenciesMs.push(Math.max(0, Math.round(sample.durationMs)));
        if (b.latenciesMs.length > MAX_LATENCY_SAMPLES) {
          b.latenciesMs.splice(0, b.latenciesMs.length - MAX_LATENCY_SAMPLES);
        }
      }
      if (sample.budgetLevel) {
        b.budgetCounts[sample.budgetLevel] += 1;
      }
      if (sample.estimatedPromptTokens !== undefined && sample.estimatedPromptTokens > 0) {
        b.promptTokens.push(Math.round(sample.estimatedPromptTokens));
        if (b.promptTokens.length > MAX_LATENCY_SAMPLES) {
          b.promptTokens.splice(0, b.promptTokens.length - MAX_LATENCY_SAMPLES);
        }
      }
    };

    apply(this.globalRag);
    const chatRag = this.ragByChat.get(sample.chatId) ?? emptyRagBucket();
    apply(chatRag);
    this.ragByChat.set(sample.chatId, chatRag);
  }

  public getRagStats(chatId?: number): {
    queries: number;
    skipped: number;
    hits: number;
    hitRatePct: number;
    bm25Hits: number;
    vectorHits: number;
    rewritten: number;
    avgMs: number;
    avgPromptTokens: number;
    budgetCounts: Record<"lite" | "standard" | "full", number>;
  } {
    const b = chatId !== undefined ? this.ragByChat.get(chatId) ?? emptyRagBucket() : this.globalRag;
    const avgMs =
      b.latenciesMs.length > 0
        ? Math.round(b.latenciesMs.reduce((a, n) => a + n, 0) / b.latenciesMs.length)
        : 0;
    const avgPromptTokens =
      b.promptTokens.length > 0
        ? Math.round(b.promptTokens.reduce((a, n) => a + n, 0) / b.promptTokens.length)
        : 0;
    const hitRatePct = b.queries > 0 ? Math.round((b.hits / b.queries) * 100) : 0;
    return {
      queries: b.queries,
      skipped: b.skipped,
      hits: b.hits,
      hitRatePct,
      bm25Hits: b.bm25Hits,
      vectorHits: b.vectorHits,
      rewritten: b.rewritten,
      avgMs,
      avgPromptTokens,
      budgetCounts: { ...b.budgetCounts },
    };
  }

  private schedulePersist(): void {
    if (!this.sandbox || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      const snapshot = {
        uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
        global: this.globalBucket,
        recentTraces: this.recentTraces.slice(-15),
        updatedAt: new Date().toISOString(),
      };
      void this.sandbox!.writeTextFile(METRICS_FILE, `${JSON.stringify(snapshot, null, 2)}\n`).catch(
        () => undefined,
      );
    }, 5_000);
    this.saveTimer.unref();
  }

  public getStats(chatId?: number): {
    uptimeSec: number;
    turns: number;
    errors: number;
    failovers: number;
    avgMs: number;
    p95Ms: number;
    topTools: Array<[string, number]>;
    providers: Record<string, number>;
    lastError?: string | undefined;
  } {
    const bucket = chatId !== undefined ? this.byChat.get(chatId) ?? emptyBucket() : this.globalBucket;
    const sorted = [...bucket.latenciesMs].sort((a, b) => a - b);
    const avgMs =
      sorted.length > 0 ? Math.round(sorted.reduce((sum, n) => sum + n, 0) / sorted.length) : 0;
    const p95Ms = percentile(sorted, 95);
    const topTools = Object.entries(bucket.toolCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);

    return {
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      turns: bucket.totalTurns,
      errors: bucket.errors,
      failovers: bucket.failovers,
      avgMs,
      p95Ms,
      topTools,
      providers: { ...bucket.providerCounts },
      lastError: bucket.lastError,
    };
  }

  public getAverageStageTimings(chatId?: number): {
    samples: number;
    preFetchMs: number;
    ragMs: number;
    llmMs: number;
    toolMs: number;
    preFlightMs: number;
  } {
    const filtered = this.recentTraces.filter(
      (t) => t.stageTimings && (chatId === undefined || t.chatId === chatId),
    );
    if (filtered.length === 0) {
      return { samples: 0, preFetchMs: 0, ragMs: 0, llmMs: 0, toolMs: 0, preFlightMs: 0 };
    }
    const avg = (pick: (s: TurnStageTimings) => number | undefined): number =>
      Math.round(filtered.reduce((acc, t) => acc + (pick(t.stageTimings!) ?? 0), 0) / filtered.length);
    return {
      samples: filtered.length,
      preFetchMs: avg((s) => s.preFetchMs),
      ragMs: avg((s) => s.ragMs),
      llmMs: avg((s) => s.llmMs),
      toolMs: avg((s) => s.toolMs),
      preFlightMs: avg((s) => s.preFlightMs),
    };
  }

  public formatReport(
    chatId?: number,
    activeWorkers?: number,
    includeInfraDetails = false,
  ): string {
    const scope = chatId !== undefined ? "nhóm này" : "toàn hệ thống";
    const s = this.getStats(chatId);
    const g = this.getStats(undefined);
    const mins = Math.floor(s.uptimeSec / 60);
    const errRate = s.turns > 0 ? `${Math.round((s.errors / s.turns) * 100)}%` : "0%";
    const toolsStr =
      s.topTools.length > 0
        ? s.topTools.map(([k, v]) => `${k}(${v})`).join(", ")
        : "(chưa gọi tool nào)";
    const provStr =
      Object.entries(s.providers)
        .map(([k, v]) => `${k}:${v}`)
        .join(", ") || "(chưa có)";

    const lines = [
      `📊 Hiệu năng Cục Súc (${scope}):`,
      `• Uptime: ${mins} phút | Lượt xử lý: ${s.turns}${includeInfraDetails ? ` (toàn bot: ${g.turns})` : ""}`,
      `• Độ trễ: TB ${(s.avgMs / 1000).toFixed(1)}s | P95 ${(s.p95Ms / 1000).toFixed(1)}s`,
      ...((): string[] => {
        const timing = this.getTurnTimingStats(chatId);
        if (!includeInfraDetails || timing.total.samples === 0) return [];
        return [`• Từ lúc nhận lượt (${timing.total.samples} mẫu, gồm ${timing.failures} lỗi): P50 ${timing.total.p50Ms}ms | P95 ${timing.total.p95Ms}ms | Chờ queue P95 ${timing.phases.queue?.p95Ms ?? "chưa đo"}ms`];
      })(),
      ...((): string[] => {
        const st = this.getAverageStageTimings(chatId);
        if (st.samples === 0) return [];
        return [
          `• Phân rã độ trễ (${st.samples} lượt gần nhất): PreFetch ${st.preFetchMs}ms | RAG ${st.ragMs}ms | LLM ${(st.llmMs / 1000).toFixed(1)}s | Tools ${(st.toolMs / 1000).toFixed(1)}s | PreFlight ${st.preFlightMs}ms`,
        ];
      })(),
      `• Tỷ lệ lỗi: ${s.errors}/${s.turns} (${errRate})${includeInfraDetails ? ` | Failover dự phòng: ${s.failovers}` : ""}`,
      ...(includeInfraDetails && activeWorkers !== undefined
        ? [`• Workers đang sống: ${activeWorkers}`]
        : []),
      ...(includeInfraDetails ? [`• Provider: ${provStr}`] : []),
      `• Top tools: ${toolsStr}`,
      ...((): string[] => {
        const rag = this.getRagStats(chatId);
        if (rag.queries === 0 && rag.skipped === 0) return [];
        const linesOut = [
          `• Hybrid RAG: ${rag.hits}/${rag.queries} trúng (${rag.hitRatePct}%) | Tiết kiệm (skip): ${rag.skipped} | BM25: ${rag.bm25Hits} | Vector: ${rag.vectorHits} | Rewrite: ${rag.rewritten} | TB ${rag.avgMs}ms`,
        ];
        if (rag.avgPromptTokens > 0) {
          linesOut.push(
            `• Ngân sách Prompt: TB ~${rag.avgPromptTokens} tok/lượt (Lite: ${rag.budgetCounts.lite} | Std: ${rag.budgetCounts.standard} | Full: ${rag.budgetCounts.full})`,
          );
        }
        return linesOut;
      })(),
      ...(includeInfraDetails && s.lastError ? [`• Lỗi gần nhất: ${s.lastError}`] : []),
    ];
    return lines.join("\n");
  }
}
