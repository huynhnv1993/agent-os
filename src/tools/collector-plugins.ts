import type { DomainObservationRecord, PredictionLedgerRecord } from "../storage/analytics-engine-db.js";
import type { DomainManifest } from "../storage/domain-registry.js";
import { isCalendarDate } from "../ai/item-statistics.js";
import {
  backfillXsmbHistory,
  fetchValidatedXsmbForDate,
  fetchYahooFinanceSeries,
  validateXsmbPrizeSequence,
  type PredictionEvaluationOutcome,
  type ValidatedFetchedObservation,
} from "./domain-collectors.js";

export interface DomainCollectorPlugin {
  readonly pluginId: string;
  readonly description: string;
  backfill(options: {
    manifest: DomainManifest;
    entityKey: string;
    minDaysDesired: number;
    existingDates: Set<string>;
  }): Promise<{ observations: ValidatedFetchedObservation[]; sourceLabel: string }>;
  fetchSingleDate?(options: {
    manifest: DomainManifest;
    entityKey: string;
    targetDate: string;
  }): Promise<ValidatedFetchedObservation | null>;
}

/**
 * Pluggable Collector Registry (v14):
 * Decouples external data adapters (`yahoo_finance`, `xsmb_vn`, `manual`, future custom plugins)
 * from core domain analytics so NO domain name is ever hardcoded in core execution logic!
 */
export class CollectorPluginRegistry {
  private readonly plugins = new Map<string, DomainCollectorPlugin>();

  constructor() {
    // Register built-in optional plugins
    this.register({
      pluginId: "yahoo_finance",
      description: "Yahoo Finance daily OHLCV chart series (VN equities, indices, gold futures, FX, crypto)",
      backfill: async ({ manifest, entityKey }) => {
        const res = await fetchYahooFinanceSeries(manifest.domainId, entityKey, "3mo");
        return {
          observations: res.observations,
          sourceLabel: `Yahoo Finance (${res.symbol})`,
        };
      },
      fetchSingleDate: async ({ manifest, entityKey, targetDate }) => {
        const res = await fetchYahooFinanceSeries(manifest.domainId, entityKey, "1mo");
        return res.observations.find((o) => o.obsDate === targetDate) ?? null;
      },
    });

    this.register({
      pluginId: "xsmb_vn",
      description: "Official XSMB 27-prize structured RSS + exact DOM-ID collector",
      backfill: async ({ minDaysDesired, existingDates }) => {
        const observations = await backfillXsmbHistory({
          targetDays: Math.max(minDaysDesired, 42),
          existingDates,
        });
        return {
          observations,
          sourceLabel: "xskt.com.vn RSS + xoso.com.vn (27 giải chuẩn)",
        };
      },
      fetchSingleDate: async ({ targetDate }) => fetchValidatedXsmbForDate(targetDate),
    });

    this.register({
      pluginId: "manual",
      description: "Manual / web_search / ingest_observation data ingestion (any custom domain)",
      backfill: async () => ({ observations: [], sourceLabel: "manual" }),
    });
  }

  public register(plugin: DomainCollectorPlugin): void {
    this.plugins.set(plugin.pluginId.trim().toLowerCase(), plugin);
  }

  public get(pluginId: string): DomainCollectorPlugin | undefined {
    return this.plugins.get(pluginId.trim().toLowerCase());
  }

  public listIds(): string[] {
    return [...this.plugins.keys()];
  }
}

/**
 * Schema-Driven Dynamic Observation Validator (Zero Hardcoded Domain Names!):
 * Validates any observation payload strictly against `manifest.metricSchema`.
 */
export function validateObservationByManifest(
  manifest: DomainManifest,
  obsDate: string,
  metrics: Record<string, unknown>,
): Record<string, unknown> {
  if (!isCalendarDate(obsDate)) {
    throw new Error(`Ngày quan sát không hợp lệ (cần YYYY-MM-DD): "${obsDate}"`);
  }
  if (!metrics || Object.keys(metrics).length === 0) {
    throw new Error("Dữ liệu quan sát trống.");
  }

  const schema = manifest.metricSchema;
  const out: Record<string, unknown> = { ...metrics };

  // Normalize primary numeric aliases (`close`/`price`/`sellPrice` -> `value`) if schema expects numeric `value`
  if (schema.primaryNumericField && out[schema.primaryNumericField] === undefined) {
    const fallback = out.value ?? out.close ?? out.price ?? out.sellPrice;
    if (fallback !== undefined) {
      out[schema.primaryNumericField] = fallback;
    }
  }

  // Normalize `prizes27` -> `arrayField` if present
  if (schema.arrayField && Array.isArray(out.prizes27)) {
    const prizes = out.prizes27.map((v) => String(v).trim());
    if (schema.arrayExactLength === 27 && !validateXsmbPrizeSequence(prizes)) {
      throw new Error("Cấu trúc 27 giải không đúng độ dài chữ số chuẩn.");
    }
    out[schema.arrayField] = prizes.map((p) => p.slice(-2));
  } else if (schema.arrayField && !Array.isArray(out[schema.arrayField]) && Array.isArray(out.numbers)) {
    out[schema.arrayField] = out.numbers;
  }

  for (const reqField of schema.requiredFields) {
    if (out[reqField] === undefined || out[reqField] === null) {
      throw new Error(`Thiếu trường bắt buộc "${reqField}" cho lĩnh vực "${manifest.domainId}".`);
    }
  }

  const numericFields = new Set([...schema.numericFields, ...schema.positiveFields,
    ...(schema.primaryNumericField ? [schema.primaryNumericField] : [])]);
  for (const numField of numericFields) {
    if (out[numField] !== undefined) {
      const raw = out[numField];
      if ((typeof raw !== "number" && typeof raw !== "string") || (typeof raw === "string" && !raw.trim())) {
        throw new Error(`Trường số "${numField}" phải là số hoặc chuỗi số không rỗng.`);
      }
      const n = Number(raw);
      if (!Number.isFinite(n)) {
        throw new Error(`Trường số "${numField}" không hợp lệ: ${String(out[numField])}`);
      }
      out[numField] = n;
    }
  }

  for (const posField of schema.positiveFields) {
    if (out[posField] !== undefined) {
      const n = Number(out[posField]);
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error(`Trường "${posField}" phải là số dương hợp lệ (> 0).`);
      }
      out[posField] = n;
    }
  }

  if (schema.arrayField && out[schema.arrayField] !== undefined) {
    if (!Array.isArray(out[schema.arrayField])) {
      throw new Error(`Trường "${schema.arrayField}" phải là danh sách (array).`);
    }
    const arr = (out[schema.arrayField] as unknown[]).map((v) => String(v).trim());
    if (schema.arrayExactLength !== undefined && arr.length !== schema.arrayExactLength) {
      throw new Error(
        `Trường "${schema.arrayField}" yêu cầu đúng ${schema.arrayExactLength} phần tử (nhận ${arr.length}).`,
      );
    }
    out[schema.arrayField] = arr;
  }

  return out;
}

/**
 * Dynamic 4-Mode Prediction Evaluator (Zero Hardcoded Domain Names!):
 * Supports `set_match`, `directional_numeric`, `numeric_error`, and `exact_label` for ANY domain!
 */
export function evaluatePredictionByManifest(
  manifest: DomainManifest,
  prediction: PredictionLedgerRecord,
  actual: DomainObservationRecord,
): PredictionEvaluationOutcome {
  switch (manifest.evaluatorMode) {
    case "set_match": {
      const arrayField = manifest.metricSchema.arrayField ?? "lo27";
      const rawActual = actual.metrics[arrayField] ?? actual.metrics.numbers ?? actual.metrics.items ?? [];
      const actualSet = new Set(
        (Array.isArray(rawActual) ? rawActual : [rawActual]).map((v) => String(v).trim().toLowerCase()),
      );
      const rawPred = prediction.prediction.numbers ?? prediction.prediction.picks ?? prediction.prediction.items ?? [];
      const predItems = (Array.isArray(rawPred) ? rawPred : [rawPred])
        .map((v) => String(v).trim().toLowerCase())
        .filter(Boolean);
      const matched = predItems.filter((item) => actualSet.has(item));
      return {
        hit: matched.length > 0,
        hitCount: matched.length,
        totalPredicted: predItems.length,
        matchedItems: matched,
        detail:
          matched.length > 0
            ? `Khớp ${matched.length}/${predItems.length} mục (${matched.join(", ")})`
            : `Không khớp 0/${predItems.length} mục (${predItems.join(", ")})`,
      };
    }

    case "numeric_error": {
      const pField = manifest.metricSchema.primaryNumericField ?? "value";
      const actualVal = Number(actual.metrics[pField] ?? actual.metrics.value ?? actual.metrics.close ?? NaN);
      const targetVal = Number(prediction.prediction.targetValue ?? prediction.prediction.value ?? NaN);
      const tolerancePct = Number(prediction.prediction.tolerancePct ?? 5);
      if (Number.isFinite(actualVal) && Number.isFinite(targetVal) && actualVal !== 0) {
        const errPct = Number(((Math.abs(actualVal - targetVal) / Math.abs(actualVal)) * 100).toFixed(2));
        const hit = errPct <= tolerancePct;
        return {
          hit,
          hitCount: hit ? 1 : 0,
          totalPredicted: 1,
          matchedItems: hit ? [String(actualVal)] : [],
          detail: `${hit ? "Đạt sai số cho phép" : "Vượt sai số"} (dự báo=${targetVal}, thực tế=${actualVal}, sai số=${errPct}% vs ngưỡng ${tolerancePct}%)`,
        };
      }
      return {
        hit: false,
        hitCount: 0,
        totalPredicted: 1,
        matchedItems: [],
        detail: "Thiếu targetValue hoặc giá trị thực tế hợp lệ để tính sai số.",
      };
    }

    case "exact_label": {
      const actualLabel = String(
        actual.metrics.label ?? actual.metrics.result ?? actual.metrics.outcome ?? actual.metrics.winner ?? "",
      )
        .trim()
        .toLowerCase();
      const predLabel = String(
        prediction.prediction.label ?? prediction.prediction.result ?? prediction.prediction.winner ?? "",
      )
        .trim()
        .toLowerCase();
      const hit = Boolean(actualLabel && predLabel && actualLabel === predLabel);
      return {
        hit,
        hitCount: hit ? 1 : 0,
        totalPredicted: 1,
        matchedItems: hit ? [actualLabel] : [],
        detail: `${hit ? "Đúng nhãn" : "Lệch nhãn"} (dự báo="${predLabel}", thực tế="${actualLabel}")`,
      };
    }

    case "directional_numeric":
    default: {
      const pField = manifest.metricSchema.primaryNumericField ?? "value";
      const actualVal = Number(actual.metrics[pField] ?? actual.metrics.value ?? actual.metrics.close ?? actual.metrics.price);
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
        detail: `Đã ghi nhận thực tế (${JSON.stringify(actual.metrics).slice(0, 120)}) nhưng thiếu mốc tham chiếu.`,
      };
    }
  }
}
