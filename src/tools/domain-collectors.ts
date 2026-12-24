import { z } from "zod";
import { safeExternalFetch } from "../security/safe-fetch.js";
import type { DomainObservationRecord, PredictionLedgerRecord } from "../storage/analytics-engine-db.js";

/**
 * Exact structural digit lengths for all 27 prizes of an authentic XSMB draw:
 * ĐB (1x5), G1 (1x5), G2 (2x5), G3 (6x5), G4 (4x4), G5 (6x4), G6 (3x3), G7 (4x2) = 27 prizes.
 * Enforcing this sequence makes it mathematically impossible for navbar/date HTML noise to pass!
 */
export const XSMB_PRIZE_DIGIT_LENGTHS = [
  5, // ĐB
  5, // G1
  5, 5, // G2
  5, 5, 5, 5, 5, 5, // G3
  4, 4, 4, 4, // G4
  4, 4, 4, 4, 4, 4, // G5
  3, 3, 3, // G6
  2, 2, 2, 2, // G7
] as const;

/**
 * Strict Zod Invariant Schemas for Domain Observations (Garbage-In Guard):
 * Rejects malformed/partial scraped data before it can pollute time-series or backtests.
 */
export const xsmbObservationSchema = z.object({
  obsDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  lo27: z.array(z.string().regex(/^\d{2}$/)).length(27),
  giaiDB: z.string().regex(/^\d{5}$/).optional(),
  prizes27: z.array(z.string().regex(/^\d{2,5}$/)).length(27).optional(),
});

export const numericObservationSchema = z.object({
  obsDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  value: z.number().finite().positive(),
  volume: z.number().finite().nonnegative().optional(),
  buyPrice: z.number().finite().positive().optional(),
  sellPrice: z.number().finite().positive().optional(),
});

export interface PredictionEvaluationOutcome {
  hit: boolean;
  hitCount: number;
  totalPredicted: number;
  matchedItems: string[];
  detail: string;
}

export interface ValidatedFetchedObservation {
  obsDate: string;
  metrics: Record<string, unknown>;
  sourceUrl: string;
}

/**
 * Validates that a 27-element prize array matches exact XSMB prize digit lengths
 * (ĐB=5, G1=5, G2=2x5, G3=6x5, G4=4x4, G5=6x4, G6=3x3, G7=4x2).
 */
export function validateXsmbPrizeSequence(prizes: string[]): boolean {
  if (prizes.length !== 27) return false;
  for (let i = 0; i < 27; i += 1) {
    const token = prizes[i]?.trim() ?? "";
    const expectedLen = XSMB_PRIZE_DIGIT_LENGTHS[i]!;
    if (token.length !== expectedLen || !/^\d+$/.test(token)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates and normalizes observation payload according to domain invariants.
 * Throws a descriptive error if invariants fail (never writes corrupted data).
 */
export function validateDomainObservation(
  domain: string,
  obsDate: string,
  metrics: Record<string, unknown>,
): Record<string, unknown> {
  const normDomain = domain.trim().toLowerCase();
  if (normDomain === "xsmb") {
    const rawPrizes = Array.isArray(metrics.prizes27)
      ? metrics.prizes27.map((v) => String(v).trim())
      : undefined;
    if (rawPrizes && !validateXsmbPrizeSequence(rawPrizes)) {
      throw new Error("Cấu trúc 27 giải XSMB không đúng độ dài chữ số chuẩn (ĐB..G7).");
    }

    const rawArr = rawPrizes
      ? rawPrizes.map((p) => p.slice(-2))
      : Array.isArray(metrics.lo27)
        ? metrics.lo27
        : Array.isArray(metrics.numbers)
          ? metrics.numbers
          : [];
    const normalized = rawArr.map((v) => String(v).trim().padStart(2, "0").slice(-2));
    const giaiDBCandidate =
      rawPrizes?.[0] ?? (typeof metrics.giaiDB === "string" ? metrics.giaiDB.trim() : undefined);
    const parsed = xsmbObservationSchema.parse({
      obsDate,
      lo27: normalized,
      ...(giaiDBCandidate && /^\d{5}$/.test(giaiDBCandidate) ? { giaiDB: giaiDBCandidate } : {}),
      ...(rawPrizes ? { prizes27: rawPrizes } : {}),
    });
    return {
      lo27: parsed.lo27,
      ...(parsed.giaiDB ? { giaiDB: parsed.giaiDB } : {}),
      ...(parsed.prizes27 ? { prizes27: parsed.prizes27 } : {}),
    };
  }

  if (normDomain === "stock_vn" || normDomain === "gold_vn") {
    const rawVal = metrics.value ?? metrics.close ?? metrics.price ?? metrics.sellPrice;
    const valNum = typeof rawVal === "number" ? rawVal : Number(rawVal);
    const parsed = numericObservationSchema.parse({
      obsDate,
      value: valNum,
      ...(metrics.volume !== undefined && Number.isFinite(Number(metrics.volume))
        ? { volume: Number(metrics.volume) }
        : {}),
      ...(metrics.buyPrice !== undefined && Number.isFinite(Number(metrics.buyPrice))
        ? { buyPrice: Number(metrics.buyPrice) }
        : {}),
      ...(metrics.sellPrice !== undefined && Number.isFinite(Number(metrics.sellPrice))
        ? { sellPrice: Number(metrics.sellPrice) }
        : {}),
    });
    return {
      ...metrics,
      value: parsed.value,
      close: parsed.value,
      ...(parsed.volume !== undefined ? { volume: parsed.volume } : {}),
    };
  }

  // General domain: enforce valid ISO date & non-empty object
  if (!/^\d{4}-\d{2}-\d{2}$/.test(obsDate)) {
    throw new Error(`Ngày quan sát không hợp lệ (cần YYYY-MM-DD): "${obsDate}"`);
  }
  if (Object.keys(metrics).length === 0) {
    throw new Error("Dữ liệu quan sát trống.");
  }
  return metrics;
}

/**
 * Parses a single `<item>` block from `xskt.com.vn/rss-feed/mien-bac-xsmb.rss`.
 * Extracts exact ISO date from `<link>` (`ngay-D-M-YYYY`) and exact 27 prizes by labeled tier (`ĐB:`..`7:`).
 */
export function parseXsktRssItem(itemXml: string): ValidatedFetchedObservation | null {
  const linkMatch = itemXml.match(/<link>\s*(https?:\/\/[^<]+?)\s*<\/link>/i);
  const descMatch = itemXml.match(/<description>([\s\S]*?)<\/description>/i);
  if (!linkMatch || !descMatch) return null;

  const link = linkMatch[1]!.trim();
  const dateMatch = link.match(/ngay-(\d{1,2})-(\d{1,2})-(\d{4})/i);
  if (!dateMatch) return null;
  const obsDate = `${dateMatch[3]}-${dateMatch[2]!.padStart(2, "0")}-${dateMatch[1]!.padStart(2, "0")}`;

  const desc = descMatch[1]!
    .replace(/<!\[CDATA\[|\]\]>/g, "")
    .replace(/&nbsp;/g, " ")
    .trim();

  const tierRegexes: Array<{ key: string; re: RegExp; expectedCount: number; expectedDigits: number }> = [
    { key: "DB", re: /(?:ĐB|DB)\s*:\s*([^\n<]+)/i, expectedCount: 1, expectedDigits: 5 },
    { key: "1", re: /(?:^|\n)\s*1\s*:\s*([^\n<]+)/, expectedCount: 1, expectedDigits: 5 },
    { key: "2", re: /(?:^|\n)\s*2\s*:\s*([^\n<]+)/, expectedCount: 2, expectedDigits: 5 },
    { key: "3", re: /(?:^|\n)\s*3\s*:\s*([^\n<]+)/, expectedCount: 6, expectedDigits: 5 },
    { key: "4", re: /(?:^|\n)\s*4\s*:\s*([^\n<]+)/, expectedCount: 4, expectedDigits: 4 },
    { key: "5", re: /(?:^|\n)\s*5\s*:\s*([^\n<]+)/, expectedCount: 6, expectedDigits: 4 },
    { key: "6", re: /(?:^|\n)\s*6\s*:\s*([^\n<]+)/, expectedCount: 3, expectedDigits: 3 },
    { key: "7", re: /(?:^|\n)\s*7\s*:\s*([^\n<]+)/, expectedCount: 4, expectedDigits: 2 },
  ];

  const prizes27: string[] = [];
  for (const tier of tierRegexes) {
    const m = desc.match(tier.re);
    if (!m) return null;
    const nums = m[1]!.match(/\b\d+\b/g) ?? [];
    if (nums.length !== tier.expectedCount) return null;
    for (const num of nums) {
      if (num.length !== tier.expectedDigits) return null;
      prizes27.push(num);
    }
  }

  if (!validateXsmbPrizeSequence(prizes27)) return null;
  const metrics = validateDomainObservation("xsmb", obsDate, { prizes27 });
  return { obsDate, metrics, sourceUrl: link };
}

/**
 * Fetches ~9 recent verified XSMB draws in ONE fast HTTP request from official XSKT RSS.
 */
export async function fetchRecentXsmbRss(): Promise<ValidatedFetchedObservation[]> {
  const url = "https://xskt.com.vn/rss-feed/mien-bac-xsmb.rss";
  try {
    const fetched = await safeExternalFetch(url, { timeoutMs: 10_000, maxBytes: 512_000 });
    const xml = fetched.buffer.toString("utf8");
    const items = xml.match(/<item>[\s\S]*?<\/item>/gi) ?? [];
    const results: ValidatedFetchedObservation[] = [];
    for (const item of items) {
      const parsed = parseXsktRssItem(item);
      if (parsed) results.push(parsed);
    }
    return results.sort((a, b) => a.obsDate.localeCompare(b.obsDate));
  } catch {
    return [];
  }
}

/**
 * Parses the exact DOM prize span IDs (`mb_prizeDB_item0` .. `mb_prize7_item3`) from `xoso.com.vn` HTML.
 * Rejects any page that doesn't contain all 27 exact-length prize elements (ZERO navbar/date noise!).
 */
export function parseXosoHtmlPrizes(html: string, targetIsoDate: string, sourceUrl: string): ValidatedFetchedObservation | null {
  const expectedIds = [
    "mb_prizeDB_item0",
    "mb_prize1_item0",
    "mb_prize2_item0", "mb_prize2_item1",
    "mb_prize3_item0", "mb_prize3_item1", "mb_prize3_item2", "mb_prize3_item3", "mb_prize3_item4", "mb_prize3_item5",
    "mb_prize4_item0", "mb_prize4_item1", "mb_prize4_item2", "mb_prize4_item3",
    "mb_prize5_item0", "mb_prize5_item1", "mb_prize5_item2", "mb_prize5_item3", "mb_prize5_item4", "mb_prize5_item5",
    "mb_prize6_item0", "mb_prize6_item1", "mb_prize6_item2",
    "mb_prize7_item0", "mb_prize7_item1", "mb_prize7_item2", "mb_prize7_item3",
  ];

  const prizes27: string[] = [];
  for (const id of expectedIds) {
    const re = new RegExp(`id=["']?${id}["']?[^>]*>\\s*(\\d{2,5})\\s*<`, "i");
    const m = html.match(re);
    if (!m?.[1]) return null;
    prizes27.push(m[1].trim());
  }

  if (!validateXsmbPrizeSequence(prizes27)) return null;
  const metrics = validateDomainObservation("xsmb", targetIsoDate, { prizes27 });
  return { obsDate: targetIsoDate, metrics, sourceUrl };
}

/**
 * Fetches and validates an exact 27-prize XSMB draw for `targetIsoDate` (`YYYY-MM-DD`).
 * Priority: 1) Official XSKT RSS (fast, structured) -> 2) Exact DOM IDs on `xoso.com.vn`.
 */
export async function fetchValidatedXsmbForDate(
  targetIsoDate: string,
): Promise<ValidatedFetchedObservation | null> {
  const [y, m, d] = targetIsoDate.split("-");
  if (!y || !m || !d) return null;

  // 1. Check fast XSKT RSS feed first (covers recent ~9 days in one structured XML call)
  const rssItems = await fetchRecentXsmbRss();
  const hitFromRss = rssItems.find((item) => item.obsDate === targetIsoDate);
  if (hitFromRss) return hitFromRss;

  // 2. Fallback to exact DOM-ID extraction on xoso.com.vn for arbitrary historical dates
  const ddmmyyyy = `${d}-${m}-${y}`;
  const url = `https://xoso.com.vn/xsmb-${ddmmyyyy}.html`;
  try {
    const fetched = await safeExternalFetch(url, { timeoutMs: 10_000, maxBytes: 1_500_000 });
    const html = fetched.buffer.toString("utf8");
    return parseXosoHtmlPrizes(html, targetIsoDate, fetched.finalUrl);
  } catch {
    return null;
  }
}

/**
 * Live Cold-Start & Catch-Up Backfiller for XSMB:
 * Fetches verified historical draws (RSS first, then bounded-concurrency xoso.com.vn DOM-ID scraping)
 * ONLY for missing dates so SQLite `domain_observations` builds a genuine 35–45 day dataset cleanly.
 */
export async function backfillXsmbHistory(options?: {
  targetDays?: number | undefined;
  existingDates?: Set<string> | undefined;
  referenceDateIso?: string | undefined;
}): Promise<ValidatedFetchedObservation[]> {
  const targetDays = Math.max(7, Math.min(60, options?.targetDays ?? 42));
  const existing = new Set(options?.existingDates ?? []);
  const collected = new Map<string, ValidatedFetchedObservation>();

  // Step 1: Fast RSS grab (gets ~9 latest verified draws in ~200ms)
  const rssItems = await fetchRecentXsmbRss();
  for (const item of rssItems) {
    if (!existing.has(item.obsDate)) {
      collected.set(item.obsDate, item);
      existing.add(item.obsDate);
    }
  }

  // Determine anchor date (latest RSS date or reference date) and compute missing dates to backfill
  const anchorIso =
    options?.referenceDateIso ??
    rssItems[rssItems.length - 1]?.obsDate ??
    new Date().toISOString().slice(0, 10);
  const anchorMs = Date.parse(`${anchorIso}T12:00:00Z`);
  if (!Number.isFinite(anchorMs)) {
    return [...collected.values()].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
  }

  const missingDates: string[] = [];
  for (let offset = 0; offset < targetDays; offset += 1) {
    const iso = new Date(anchorMs - offset * 86_400_000).toISOString().slice(0, 10);
    if (!existing.has(iso)) {
      missingDates.push(iso);
    }
  }

  // Step 2: Fetch remaining historical dates with bounded concurrency (4) from xoso.com.vn DOM IDs
  const CONCURRENCY = 4;
  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < missingDates.length) {
      const idx = cursor;
      cursor += 1;
      const iso = missingDates[idx]!;
      const [y, m, d] = iso.split("-");
      if (!y || !m || !d) continue;
      const url = `https://xoso.com.vn/xsmb-${d}-${m}-${y}.html`;
      try {
        const fetched = await safeExternalFetch(url, { timeoutMs: 8_000, maxBytes: 1_500_000 });
        const parsed = parseXosoHtmlPrizes(fetched.buffer.toString("utf8"), iso, fetched.finalUrl);
        if (parsed) {
          collected.set(parsed.obsDate, parsed);
        }
      } catch {
        // Non-fatal: skip holiday/unavailable draw cleanly
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, missingDates.length) }, () => worker()),
  );

  return [...collected.values()].sort((a, b) => a.obsDate.localeCompare(b.obsDate));
}

/**
 * Resolves a human entityKey into a Yahoo Finance ticker symbol for `stock_vn` / `gold_vn`.
 */
export function resolveYahooFinanceSymbol(domain: string, entityKey: string): string {
  const clean = entityKey.trim().toUpperCase();
  if (domain === "gold_vn") {
    if (!clean || clean === "DEFAULT" || clean === "GOLD" || clean === "SJC" || clean === "VANG") {
      return "GC=F";
    }
    return clean;
  }
  if (!clean || clean === "DEFAULT" || clean === "VNINDEX" || clean === "VN-INDEX") {
    return "^VNINDEX";
  }
  if (clean.includes(".") || clean.startsWith("^") || clean.includes("=") || clean.includes("-")) {
    return clean;
  }
  if (/^[A-Z0-9]{3}$/.test(clean)) {
    return `${clean}.VN`;
  }
  return clean;
}

/**
 * Fetches real daily OHLCV market observations from Yahoo Finance Chart API (validated via Zod).
 * Covers VN equities (FPT.VN, VCB.VN, VNM.VN, HPG.VN...), ^VNINDEX, Gold Futures (GC=F), FX & Crypto.
 */
export async function fetchYahooFinanceSeries(
  domain: string,
  entityKey: string,
  range: "1mo" | "3mo" | "6mo" = "3mo",
): Promise<{ symbol: string; observations: ValidatedFetchedObservation[] }> {
  const symbol = resolveYahooFinanceSymbol(domain, entityKey);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  try {
    const fetched = await safeExternalFetch(url, { timeoutMs: 10_000, maxBytes: 1_500_000 });
    const parsed = JSON.parse(fetched.buffer.toString("utf8")) as {
      chart?: {
        result?: Array<{
          timestamp?: number[];
          indicators?: {
            quote?: Array<{
              close?: Array<number | null>;
              volume?: Array<number | null>;
            }>;
          };
        }>;
      };
    };
    const result = parsed.chart?.result?.[0];
    const timestamps = result?.timestamp ?? [];
    const quote = result?.indicators?.quote?.[0];
    const closes = quote?.close ?? [];
    const volumes = quote?.volume ?? [];

    const byDate = new Map<string, ValidatedFetchedObservation>();
    for (let i = 0; i < timestamps.length; i += 1) {
      const ts = timestamps[i];
      const close = closes[i];
      if (typeof ts !== "number" || typeof close !== "number" || !Number.isFinite(close) || close <= 0) {
        continue;
      }
      const obsDate = new Date(ts * 1000).toISOString().slice(0, 10);
      const vol = volumes[i];
      const validated = validateDomainObservation(domain, obsDate, {
        value: Number(close.toFixed(4)),
        close: Number(close.toFixed(4)),
        ...(typeof vol === "number" && Number.isFinite(vol) && vol >= 0 ? { volume: Math.round(vol) } : {}),
        symbol,
      });
      byDate.set(obsDate, { obsDate, metrics: validated, sourceUrl: url });
    }

    return {
      symbol,
      observations: [...byDate.values()].sort((a, b) => a.obsDate.localeCompare(b.obsDate)),
    };
  } catch {
    return { symbol, observations: [] };
  }
}

/**
 * Deterministic scoring of a recorded prediction against a validated actual observation.
 */
export function evaluatePredictionAgainstObservation(
  prediction: PredictionLedgerRecord,
  actual: DomainObservationRecord,
): PredictionEvaluationOutcome {
  if (prediction.domain === "xsmb") {
    const actualLo = Array.isArray(actual.metrics.lo27)
      ? actual.metrics.lo27.map((n) => String(n).padStart(2, "0").slice(-2))
      : [];
    const actualSet = new Set(actualLo);
    const rawNums = prediction.prediction.numbers ?? prediction.prediction.picks ?? [];
    const predNums = (Array.isArray(rawNums) ? rawNums : [rawNums])
      .map((n) => String(n).trim().padStart(2, "0").slice(-2))
      .filter((s) => /^\d{2}$/.test(s));

    const matched = predNums.filter((n) => actualSet.has(n));
    return {
      hit: matched.length > 0,
      hitCount: matched.length,
      totalPredicted: predNums.length,
      matchedItems: matched,
      detail:
        matched.length > 0
          ? `Trúng ${matched.length}/${predNums.length} số (${matched.join(", ")})`
          : `Trượt 0/${predNums.length} số (${predNums.join(", ")})`,
    };
  }

  // Numeric directional or target evaluation (stock_vn / gold_vn / general_analytics)
  const actualVal = Number(actual.metrics.value ?? actual.metrics.close ?? actual.metrics.price);
  const refVal = Number(prediction.prediction.referenceValue ?? prediction.prediction.baselineValue ?? NaN);
  const expectedDir = String(prediction.prediction.direction ?? prediction.prediction.signal ?? "").toLowerCase();

  if (
    Number.isFinite(actualVal) &&
    Number.isFinite(refVal) &&
    (expectedDir === "bullish" || expectedDir === "bearish" || expectedDir === "up" || expectedDir === "down")
  ) {
    const wentUp = actualVal > refVal;
    const predictedUp = expectedDir === "bullish" || expectedDir === "up";
    const hit = wentUp === predictedUp && actualVal !== refVal;
    const pctChange = refVal !== 0 ? (((actualVal - refVal) / Math.abs(refVal)) * 100).toFixed(2) : "0.00";
    return {
      hit,
      hitCount: hit ? 1 : 0,
      totalPredicted: 1,
      matchedItems: hit ? [expectedDir] : [],
      detail: `${hit ? "Đúng hướng" : "Lệch hướng"} (dự báo ${expectedDir}, thực tế ${actualVal} [${pctChange}%])`,
    };
  }

  return {
    hit: false,
    hitCount: 0,
    totalPredicted: 1,
    matchedItems: [],
    detail: `Đã ghi nhận kết quả thực tế (${JSON.stringify(actual.metrics).slice(0, 120)}) nhưng thiếu mốc tham chiếu để chấm hướng tự động.`,
  };
}
