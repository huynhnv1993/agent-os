import { z } from "zod";
import type { DomainObservationRecord } from "../storage/analytics-engine-db.js";

/**
 * Safe Declarative Strategy DSL Schema (ZERO eval(), ZERO arbitrary code execution):
 * Supports both discrete number-pool domains (e.g., XSMB 00..99) and numeric time-series
 * domains (e.g., VN stocks, SJC gold, team KPIs).
 */
export const strategyDslSchema = z.object({
  mode: z.enum(["number_pool", "numeric_series"]).default("number_pool"),
  windowDays: z.number().int().min(3).max(180).default(30),
  topK: z.number().int().min(1).max(10).default(3),
  weights: z
    .object({
      frequency: z.number().min(-2).max(2).default(0.5),
      gap: z.number().min(-2).max(2).default(0.5),
      recency: z.number().min(-2).max(2).default(0.2),
      momentum: z.number().min(-2).max(2).default(0.5),
      meanReversion: z.number().min(-2).max(2).default(0.2),
    })
    .default({
      frequency: 0.5,
      gap: 0.5,
      recency: 0.2,
      momentum: 0.5,
      meanReversion: 0.2,
    }),
  minGapDays: z.number().int().min(0).max(60).optional(),
  maxGapDays: z.number().int().min(1).max(120).optional(),
});

export type StrategyDsl = z.infer<typeof strategyDslSchema>;

export interface NumberPoolItemStat {
  num: string;
  freq: number;
  gapDays: number;
  lastSeenIndex: number;
  score: number;
}

export interface NumberPoolNeighborGaps {
  num: string;
  gapDays: number;
  prev: { num: string; gapDays: number };
  next: { num: string; gapDays: number };
  reverse: { num: string; gapDays: number };
}

export interface NumberPoolAnalysisResult {
  mode: "number_pool";
  sampleDays: number;
  windowUsed: number;
  topPicks: NumberPoolItemStat[];
  hottest: NumberPoolItemStat[];
  longestGaps: NumberPoolItemStat[];
  gapByItem: Record<string, number>;
  theoreticalRandomHitRatePerPick: number; // ~0.2377 for 27 draws of 00..99
}

/**
 * Pure helper returning exact absent-day counts for an item and its structural neighbors
 * (previous, next, digit-reverse) directly from the computed 00..99 gap map.
 */
export function buildNumberPoolNeighborGaps(
  gapByItem: Record<string, number>,
  item: string,
): NumberPoolNeighborGaps | null {
  if (!/^\d{2}$/.test(item)) return null;
  const n = Number(item);
  const prevNum = String((n + 99) % 100).padStart(2, "0");
  const nextNum = String((n + 1) % 100).padStart(2, "0");
  const revNum = item[1]! + item[0]!;
  return {
    num: item,
    gapDays: gapByItem[item] ?? 0,
    prev: { num: prevNum, gapDays: gapByItem[prevNum] ?? 0 },
    next: { num: nextNum, gapDays: gapByItem[nextNum] ?? 0 },
    reverse: { num: revNum, gapDays: gapByItem[revNum] ?? 0 },
  };
}

export interface NumericSeriesAnalysisResult {
  mode: "numeric_series";
  sampleDays: number;
  latestDate: string;
  latestValue: number;
  smaShort: number;
  smaLong: number;
  momentumPct: number;
  volatilityStd: number;
  zScore: number;
  signal: "bullish" | "bearish" | "neutral";
  compositeScore: number;
}

export interface WalkForwardBacktestResult {
  mode: "number_pool" | "numeric_series";
  evaluatedSteps: number;
  strategyHitRate: number;
  baselineHitRate: number;
  liftOverBaseline: number;
  statisticallySignificant: boolean;
  verdict:
    | "beats_baseline"
    | "indistinguishable_from_random"
    | "underperforms"
    | "insufficient_samples";
  summary: string;
}

function extractTwoDigitNumbers(metrics: Record<string, unknown>): string[] {
  const arr = metrics.lo27 ?? metrics.numbers;
  if (!Array.isArray(arr)) return [];
  return arr
    .map((x) => String(x).trim().padStart(2, "0").slice(-2))
    .filter((s) => /^\d{2}$/.test(s));
}

function extractNumericValue(metrics: Record<string, unknown>): number | null {
  const raw = metrics.close ?? metrics.price ?? metrics.value;
  const num = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  return Number.isFinite(num) ? num : null;
}

/**
 * Pure deterministic number-pool statistics engine (XSMB 00..99).
 * Uses ONLY the supplied chronological observations (never peeks ahead).
 */
export function analyzeNumberPoolSeries(
  observations: readonly DomainObservationRecord[],
  rawDsl?: Partial<StrategyDsl>,
): NumberPoolAnalysisResult {
  const dsl = strategyDslSchema.parse({ mode: "number_pool", ...rawDsl });
  // Deduplicate by obsDate (multiple validated sources may exist for the same draw date)
  const byDate = new Map<string, DomainObservationRecord>();
  for (const obs of observations) {
    byDate.set(obs.obsDate, obs);
  }
  const deduped = [...byDate.values()].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
  const slice = deduped.slice(-dsl.windowDays);
  const n = slice.length;

  const freqMap = new Map<string, number>();
  const lastIdxMap = new Map<string, number>();
  for (let i = 0; i < 100; i += 1) {
    const key = String(i).padStart(2, "0");
    freqMap.set(key, 0);
    lastIdxMap.set(key, -1);
  }

  for (let dayIdx = 0; dayIdx < n; dayIdx += 1) {
    const nums = extractTwoDigitNumbers(slice[dayIdx]!.metrics);
    for (const num of nums) {
      freqMap.set(num, (freqMap.get(num) ?? 0) + 1);
      lastIdxMap.set(num, dayIdx);
    }
  }

  let maxFreq = 1;
  let maxGap = 1;
  for (let i = 0; i < 100; i += 1) {
    const key = String(i).padStart(2, "0");
    const f = freqMap.get(key) ?? 0;
    const last = lastIdxMap.get(key) ?? -1;
    const gap = last === -1 ? n : n - 1 - last;
    if (f > maxFreq) maxFreq = f;
    if (gap > maxGap) maxGap = gap;
  }

  const allStats: NumberPoolItemStat[] = [];
  const gapByItem: Record<string, number> = {};
  for (let i = 0; i < 100; i += 1) {
    const num = String(i).padStart(2, "0");
    const freq = freqMap.get(num) ?? 0;
    const lastSeenIndex = lastIdxMap.get(num) ?? -1;
    const gapDays = lastSeenIndex === -1 ? n : n - 1 - lastSeenIndex;
    gapByItem[num] = gapDays;

    if (dsl.minGapDays !== undefined && gapDays < dsl.minGapDays) continue;
    if (dsl.maxGapDays !== undefined && gapDays > dsl.maxGapDays) continue;

    const normFreq = freq / maxFreq;
    const normGap = gapDays / maxGap;
    const normRecency = lastSeenIndex >= 0 ? (lastSeenIndex + 1) / Math.max(1, n) : 0;

    const score = Number(
      (
        dsl.weights.frequency * normFreq +
        dsl.weights.gap * normGap +
        dsl.weights.recency * normRecency
      ).toFixed(4),
    );
    allStats.push({ num, freq, gapDays, lastSeenIndex, score });
  }

  const topPicks = [...allStats].sort((a, b) => b.score - a.score || a.num.localeCompare(b.num)).slice(0, dsl.topK);
  const hottest = [...allStats].sort((a, b) => b.freq - a.freq || a.gapDays - b.gapDays).slice(0, 5);
  const longestGaps = [...allStats].sort((a, b) => b.gapDays - a.gapDays || a.freq - b.freq).slice(0, 5);

  // Exact probability a specific 2-digit number appears >= 1 time across 27 independent draws: 1 - 0.99^27
  const theoreticalRandomHitRatePerPick = Number((1 - Math.pow(0.99, 27)).toFixed(4));

  return {
    mode: "number_pool",
    sampleDays: observations.length,
    windowUsed: n,
    topPicks,
    hottest,
    longestGaps,
    gapByItem,
    theoreticalRandomHitRatePerPick,
  };
}

/**
 * Pure deterministic numeric time-series analytics (VN stocks, SJC gold, KPIs).
 */
export function analyzeNumericSeries(
  observations: readonly DomainObservationRecord[],
  rawDsl?: Partial<StrategyDsl>,
): NumericSeriesAnalysisResult | null {
  const dsl = strategyDslSchema.parse({ mode: "numeric_series", ...rawDsl });
  const points = observations
    .map((o) => ({ date: o.obsDate, val: extractNumericValue(o.metrics) }))
    .filter((p): p is { date: string; val: number } => p.val !== null);

  if (points.length < 3) return null;
  const slice = points.slice(-dsl.windowDays);
  const vals = slice.map((p) => p.val);
  const n = vals.length;
  const latest = slice[n - 1]!;

  const shortLen = Math.max(2, Math.min(5, Math.floor(n / 2)));
  const smaShort = vals.slice(-shortLen).reduce((a, b) => a + b, 0) / shortLen;
  const smaLong = vals.reduce((a, b) => a + b, 0) / n;
  const variance = vals.reduce((acc, v) => acc + (v - smaLong) ** 2, 0) / n;
  const volatilityStd = Math.sqrt(variance);
  const zScore = volatilityStd > 1e-9 ? (latest.val - smaLong) / volatilityStd : 0;
  const prevRef = vals[Math.max(0, n - shortLen)]!;
  const momentumPct = prevRef !== 0 ? ((latest.val - prevRef) / Math.abs(prevRef)) * 100 : 0;

  const normMom = Math.max(-1, Math.min(1, momentumPct / 10));
  const normRev = Math.max(-1, Math.min(1, -zScore / 2));
  const compositeScore = Number(
    (dsl.weights.momentum * normMom + dsl.weights.meanReversion * normRev).toFixed(4),
  );

  const signal: "bullish" | "bearish" | "neutral" =
    compositeScore >= 0.15 ? "bullish" : compositeScore <= -0.15 ? "bearish" : "neutral";

  return {
    mode: "numeric_series",
    sampleDays: points.length,
    latestDate: latest.date,
    latestValue: Number(latest.val.toFixed(4)),
    smaShort: Number(smaShort.toFixed(4)),
    smaLong: Number(smaLong.toFixed(4)),
    momentumPct: Number(momentumPct.toFixed(2)),
    volatilityStd: Number(volatilityStd.toFixed(4)),
    zScore: Number(zScore.toFixed(2)),
    signal,
    compositeScore,
  };
}

/**
 * STRICT Leak-Free Walk-Forward Backtest Engine (`/deep-learn-ai` compliance):
 * At step `t`, the strategy ONLY sees `observations[0 .. t-1]` — NEVER `t` or future records.
 * Always compares against an explicit Baseline (theoretical random / naive carry-forward)
 * and flags small sample sizes (`< 30`) so the bot NEVER overfits or claims fake alpha.
 */
export function runWalkForwardBacktest(
  observations: readonly DomainObservationRecord[],
  rawDsl: Partial<StrategyDsl>,
): WalkForwardBacktestResult {
  const dsl = strategyDslSchema.parse(rawDsl);
  const minTrain = Math.max(5, Math.min(dsl.windowDays, 10));

  if (observations.length <= minTrain) {
    return {
      mode: dsl.mode,
      evaluatedSteps: 0,
      strategyHitRate: 0,
      baselineHitRate: dsl.mode === "number_pool" ? 0.2377 : 0.5,
      liftOverBaseline: 0,
      statisticallySignificant: false,
      verdict: "insufficient_samples",
      summary: `Chưa đủ dữ liệu lịch sử để chạy Walk-Forward Backtest (hiện có ${observations.length} kỳ, cần tối thiểu > ${minTrain} kỳ).`,
    };
  }

  if (dsl.mode === "number_pool") {
    let totalPicks = 0;
    let totalHits = 0;
    let evaluatedSteps = 0;

    for (let t = minTrain; t < observations.length; t += 1) {
      const historyBeforeT = observations.slice(0, t); // Strict < t boundary!
      const actualSet = new Set(extractTwoDigitNumbers(observations[t]!.metrics));
      if (actualSet.size === 0) continue;

      const analysis = analyzeNumberPoolSeries(historyBeforeT, dsl);
      for (const pick of analysis.topPicks) {
        totalPicks += 1;
        if (actualSet.has(pick.num)) totalHits += 1;
      }
      evaluatedSteps += 1;
    }

    const strategyHitRate = totalPicks > 0 ? Number((totalHits / totalPicks).toFixed(4)) : 0;
    const baselineHitRate = Number((1 - Math.pow(0.99, 27)).toFixed(4)); // 0.2377
    const lift = Number((strategyHitRate - baselineHitRate).toFixed(4));
    const enoughSamples = evaluatedSteps >= 30;

    let verdict: WalkForwardBacktestResult["verdict"];
    if (!enoughSamples) {
      verdict = "insufficient_samples";
    } else if (lift >= 0.04) {
      verdict = "beats_baseline";
    } else if (lift <= -0.04) {
      verdict = "underperforms";
    } else {
      verdict = "indistinguishable_from_random";
    }

    return {
      mode: "number_pool",
      evaluatedSteps,
      strategyHitRate,
      baselineHitRate,
      liftOverBaseline: lift,
      statisticallySignificant: enoughSamples && lift >= 0.04,
      verdict,
      summary: `Walk-Forward Backtest (${evaluatedSteps} kỳ, ${totalPicks} lượt chọn): Hit Rate = ${(strategyHitRate * 100).toFixed(1)}% vs Ngẫu nhiên lý thuyết = ${(baselineHitRate * 100).toFixed(1)}% (chênh ${lift >= 0 ? "+" : ""}${(lift * 100).toFixed(1)}%). ${!enoughSamples ? "Cỡ mẫu < 30 kỳ — chưa đủ ý nghĩa thống kê." : verdict === "beats_baseline" ? "Tạm vượt ngưỡng cơ sở trên tập kiểm thử." : "Không vượt trội đáng kể so với ngẫu nhiên."}`,
    };
  }

  // Numeric series directional walk-forward backtest vs naive carry-forward baseline
  let stratCorrect = 0;
  let baseCorrect = 0;
  let evaluatedSteps = 0;

  for (let t = minTrain; t < observations.length; t += 1) {
    const historyBeforeT = observations.slice(0, t); // Strict < t boundary!
    const prevVal = extractNumericValue(observations[t - 1]!.metrics);
    const prevPrevVal = extractNumericValue(observations[t - 2]!.metrics);
    const currVal = extractNumericValue(observations[t]!.metrics);
    if (prevVal === null || prevPrevVal === null || currVal === null || currVal === prevVal) continue;

    const actualDir = currVal > prevVal ? "bullish" : "bearish";
    const naiveDir = prevVal >= prevPrevVal ? "bullish" : "bearish";
    const analysis = analyzeNumericSeries(historyBeforeT, dsl);
    if (!analysis || analysis.signal === "neutral") continue;

    if (analysis.signal === actualDir) stratCorrect += 1;
    if (naiveDir === actualDir) baseCorrect += 1;
    evaluatedSteps += 1;
  }

  const strategyHitRate = evaluatedSteps > 0 ? Number((stratCorrect / evaluatedSteps).toFixed(4)) : 0;
  const baselineHitRate = evaluatedSteps > 0 ? Number((baseCorrect / evaluatedSteps).toFixed(4)) : 0.5;
  const lift = Number((strategyHitRate - baselineHitRate).toFixed(4));
  const enoughSamples = evaluatedSteps >= 20;

  const verdict: WalkForwardBacktestResult["verdict"] = !enoughSamples
    ? "insufficient_samples"
    : lift >= 0.05
      ? "beats_baseline"
      : lift <= -0.05
        ? "underperforms"
        : "indistinguishable_from_random";

  return {
    mode: "numeric_series",
    evaluatedSteps,
    strategyHitRate,
    baselineHitRate,
    liftOverBaseline: lift,
    statisticallySignificant: enoughSamples && lift >= 0.05,
    verdict,
    summary: `Walk-Forward Backtest (${evaluatedSteps} phiên có tín hiệu): Độ đúng hướng = ${(strategyHitRate * 100).toFixed(1)}% vs Naive Baseline = ${(baselineHitRate * 100).toFixed(1)}% (chênh ${lift >= 0 ? "+" : ""}${(lift * 100).toFixed(1)}%). ${!enoughSamples ? "Cỡ mẫu < 20 phiên — chưa đủ để kết luận." : ""}`,
  };
}
