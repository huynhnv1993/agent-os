import type { AiAction } from "../../ai/action-schema.js";
import { computeItemStatistics, isCalendarDate } from "../../ai/item-statistics.js";
import { ensureDefaultPlaybooks } from "../../ai/default-playbooks.js";
import {
  analyzeNumberPoolSeries,
  analyzeNumericSeries,
  buildNumberPoolNeighborGaps,
  runWalkForwardBacktest,
  strategyDslSchema,
} from "../../ai/strategy-compute.js";
import type { DomainObservationRecord } from "../../storage/analytics-engine-db.js";
import type { DomainManifest } from "../../storage/domain-registry.js";
import type { CallerRole } from "../../security/admin-guard.js";
import {
  CollectorPluginRegistry,
  evaluatePredictionByManifest,
  validateObservationByManifest,
  type DomainCollectorPlugin,
} from "../../tools/collector-plugins.js";
import {
  evaluatePredictionAgainstObservation,
  validateDomainObservation,
} from "../../tools/domain-collectors.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "./types.js";

export type AnalyticsAction = Extract<
  AiAction,
  {
    type:
      | "register_domain"
      | "analyze_domain"
      | "ingest_observation"
      | "log_prediction"
      | "evaluate_predictions"
      | "improve_strategy"
      | "record_experience"
      | "sync_telegram_history"
      | "download_media";
  }
>;

const defaultPlugins = new CollectorPluginRegistry();

class ObservationWriteDenied extends Error {}

type ObservationWriter = { kind: "user"; role: CallerRole } | { kind: "collector"; plugin: DomainCollectorPlugin };

function todayVnIso(): string {
  const fmt = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return fmt.format(new Date());
}

/**
 * Resolves a domain manifest dynamically from `DomainRegistry` (or auto-provisions a generic
 * group-private manifest if a brand-new slug is queried on the fly — ZERO hardcoded domain branches!).
 */
function resolveOrCreateManifest(
  deps: ActionHandlerDeps,
  chatId: number,
  domainId: string,
): DomainManifest | null {
  if (!deps.domainRegistry) return null;
  const norm = domainId.trim().toLowerCase();
  const existing = deps.domainRegistry.getDomain(chatId, norm);
  if (existing) return existing;

  // Dynamic on-demand domain provisioning if slug is valid
  if (/^[a-z0-9][a-z0-9_-]{1,46}$/.test(norm)) {
    return deps.domainRegistry.registerDomain(chatId, {
      domainId: norm,
      title: `Lĩnh vực động: ${norm}`,
      description: `Kho dữ liệu & phân tích tự khởi tạo cho lĩnh vực ${norm}.`,
      keywords: [norm.replace(/_/g, " ")],
      scope: "group_private",
      domainClass: "signal_driven",
      computeMode: "numeric_series",
      evaluatorMode: "numeric_error",
      collectorPlugin: "manual",
      createdBy: "auto_provision",
    });
  }
  return null;
}

function loadDomainSeries(
  deps: ActionHandlerDeps,
  chatId: number,
  manifest: DomainManifest | null,
  domainId: string,
  entityKey: string,
  limit: number,
): DomainObservationRecord[] {
  if (deps.domainRegistry && manifest) {
    const regSeries = deps.domainRegistry.getSeries(chatId, manifest, entityKey, limit);
    if (regSeries.length > 0) return regSeries.filter(row => row.validated && isCalendarDate(row.obsDate));
  }
  // Backward-compatible fallback to per-group `analyticsDb` if pre-v14 data exists
  return deps.analyticsDb
    ? deps.analyticsDb.getSeries(chatId, domainId, entityKey, limit).filter(row => row.validated && isCalendarDate(row.obsDate))
    : [];
}

function storeDomainObservation(
  deps: ActionHandlerDeps,
  chatId: number,
  manifest: DomainManifest | null,
  domainId: string,
  input: {
    entityKey: string;
    obsDate: string;
    metrics: Record<string, unknown>;
    sourceUrl?: string | undefined;
    writer: ObservationWriter;
  },
): DomainObservationRecord {
  if (manifest && deps.domainRegistry) {
    const current = deps.domainRegistry.getDomain(chatId, domainId);
    if (!current || current.version !== manifest.version || current.scope !== manifest.scope || current.ownerChatId !== manifest.ownerChatId) {
      throw new ObservationWriteDenied("Manifest đã thay đổi; cần đọc lại lĩnh vực trước khi ghi dữ liệu.");
    }
    if (manifest.scope === "group_private" && manifest.ownerChatId !== chatId) {
      throw new ObservationWriteDenied("Không được ghi dữ liệu ngoài phạm vi nhóm hiện tại.");
    }
  }
  if (input.writer.kind === "user") {
    if (input.writer.role === "denied" || (manifest?.scope === "shared" && input.writer.role !== "owner")) {
      throw new ObservationWriteDenied("Chỉ owner được cập nhật trực tiếp dữ liệu dùng chung; dữ liệu hiện có chưa thay đổi.");
    }
  } else {
    const plugin = input.writer.plugin;
    if ((deps.collectorPlugins ?? defaultPlugins).get(plugin.pluginId) !== plugin
      || (manifest && manifest.collectorPlugin !== plugin.pluginId)
      || (manifest?.scope === "shared" && plugin.pluginId === "manual")) {
      throw new ObservationWriteDenied("Collector không khớp cấu hình hiện hành; chưa lưu dữ liệu.");
    }
  }
  if (manifest?.scope === "shared" || input.writer.kind === "collector") {
    let hasSource = false;
    try {
      const source = new URL(input.sourceUrl ?? "");
      hasSource = (source.protocol === "https:" || source.protocol === "http:") && !source.username && !source.password;
    } catch { /* Missing or malformed source is not evidence. */ }
    if (!hasSource) throw new ObservationWriteDenied("Cần URL nguồn HTTP(S) của chính số liệu mới trước khi ghi dữ liệu.");
  }
  if (!isCalendarDate(input.obsDate)) throw new Error("Ngày quan sát không hợp lệ.");
  const metrics = manifest
    ? validateObservationByManifest(manifest, input.obsDate, input.metrics)
    : validateDomainObservation(domainId, input.obsDate, input.metrics);
  if (deps.domainRegistry && manifest) {
    return deps.domainRegistry.upsertObservation(chatId, manifest, {
      entityKey: input.entityKey,
      obsDate: input.obsDate,
      metrics,
      sourceUrl: input.sourceUrl,
      validated: true,
    });
  }
  return deps.analyticsDb!.upsertObservation(chatId, {
    domain: domainId,
    entityKey: input.entityKey,
    obsDate: input.obsDate,
    metrics,
    sourceUrl: input.sourceUrl,
    validated: true,
  });
}

/**
 * Dynamic Plugin-Driven Auto-Backfill (ZERO hardcoded domain `if/else`!):
 * Looks up `manifest.collectorPlugin` in `CollectorPluginRegistry` and fetches real data only when
 * the domain's store is empty or stale.
 */
async function maybeAutoBackfillByPlugin(
  deps: ActionHandlerDeps,
  chatId: number,
  manifest: DomainManifest | null,
  domainId: string,
  entityKey: string,
  minDaysDesired: number,
): Promise<{ syncedCount: number; sourceLabel?: string | undefined }> {
  const existing = loadDomainSeries(deps, chatId, manifest, domainId, entityKey, 180);
  const existingDates = new Set(existing.map((o) => o.obsDate));
  const latestDate = existing[existing.length - 1]?.obsDate;
  const yesterdayIso = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const needsRefresh = existing.length < minDaysDesired || !latestDate || latestDate < yesterdayIso;
  if (!needsRefresh) return { syncedCount: 0 };

  const pluginId = manifest?.collectorPlugin ?? (domainId === "xsmb" ? "xsmb_vn" : domainId === "stock_vn" || domainId === "gold_vn" ? "yahoo_finance" : "manual");
  const plugins = deps.collectorPlugins ?? defaultPlugins;
  const plugin = plugins.get(pluginId);
  if (!plugin || plugin.pluginId === "manual") {
    return { syncedCount: 0 };
  }

  const effectiveManifest: DomainManifest =
    manifest ??
    ({
      domainId,
      title: domainId,
      description: domainId,
      keywords: [],
      scope: "group_private",
      domainClass: "signal_driven",
      computeMode: domainId === "xsmb" ? "number_pool" : "numeric_series",
      evaluatorMode: domainId === "xsmb" ? "set_match" : "directional_numeric",
      metricSchema: { requiredFields: [], numericFields: [], positiveFields: [] },
      collectorPlugin: pluginId,
      methodologyMd: "",
      pitfalls: [],
      version: 1,
      createdBy: "fallback",
      createdAt: "",
      updatedAt: "",
    } satisfies DomainManifest);

  const fetched = await plugin.backfill({
    manifest: effectiveManifest,
    entityKey,
    minDaysDesired,
    existingDates,
  });

  let syncedCount = 0;
  for (const item of fetched.observations) {
    if (existingDates.has(item.obsDate)) continue;
    storeDomainObservation(deps, chatId, manifest, domainId, {
      entityKey,
      obsDate: item.obsDate,
      metrics: item.metrics,
      sourceUrl: item.sourceUrl,
      writer: { kind: "collector", plugin },
    });
    existingDates.add(item.obsDate);
    syncedCount += 1;
  }

  return { syncedCount, sourceLabel: fetched.sourceLabel };
}

export async function handleAnalyticsAction(
  action: AnalyticsAction,
  execCtx: ActionExecutionContext,
  deps: ActionHandlerDeps,
  state: ActionMutableState,
): Promise<void> {
  try {
    await executeAnalyticsAction(action, execCtx, deps, state);
  } catch (error) {
    if (!(error instanceof ObservationWriteDenied)) throw error;
    await deps.audit.log({ chatId: execCtx.chatId, userId: execCtx.userId, role: execCtx.role,
      action: `ai:${action.type}`, status: "denied", detail: error.message });
    state.observations.push({ tool: action.type, status: "denied", output: error.message });
  }
}

async function executeAnalyticsAction(
  action: AnalyticsAction,
  execCtx: ActionExecutionContext,
  deps: ActionHandlerDeps,
  state: ActionMutableState,
): Promise<void> {
  const { lines, observations } = state;

  switch (action.type) {
    case "register_domain": {
      if (!deps.domainRegistry) {
        observations.push({
          tool: "register_domain",
          output: "Dynamic Domain Registry (v14) chưa được kích hoạt.",
        });
        return;
      }
      const requestedScope =
        action.scope === "shared" && execCtx.role === "owner" ? "shared" : "group_private";
      const created = deps.domainRegistry.registerDomain(execCtx.chatId, {
        domainId: action.domainId,
        title: action.title,
        description: action.description,
        keywords: action.keywords ?? [action.domainId.replace(/_/g, " ")],
        scope: requestedScope,
        domainClass: action.domainClass ?? "signal_driven",
        computeMode: action.computeMode ?? "numeric_series",
        evaluatorMode: action.evaluatorMode ?? "numeric_error",
        collectorPlugin: action.collectorPlugin ?? "manual",
        ...(action.methodologyMd ? { methodologyMd: action.methodologyMd } : {}),
        ...(action.pitfalls ? { pitfalls: action.pitfalls } : {}),
        createdBy: execCtx.displayName,
      });

      if (deps.embedder) {
        const vec = await deps.embedder
          .embed(`${created.domainId} ${created.title} ${created.description} ${created.keywords.join(" ")}`)
          .catch(() => null);
        if (vec) deps.domainRegistry.saveDomainEmbedding(created, deps.embedder.modelId, vec);
      }

      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:register_domain",
        target: `${created.domainId}:${created.scope}`,
        status: "allowed",
      });

      observations.push({
        tool: "register_domain",
        output: `🌐 Đã tạo kho lĩnh vực động \`${created.domainId}\` (${created.scope === "shared" ? `Kho chung .bot/domains/${created.domainId}.sqlite` : "Kho riêng nhóm"} | toán học=${created.computeMode} | chấm điểm=${created.evaluatorMode} | đã nối RAG 384d).`,
      });
      return;
    }

    case "analyze_domain": {
      if (!deps.analyticsDb && !deps.domainRegistry) {
        observations.push({
          tool: "analyze_domain",
          status: "failed",
          output: "Bộ máy phân tích có cấu trúc chưa được kích hoạt.",
        });
        return;
      }

      const domain = action.domain.trim().toLowerCase();
      const entityKey = (action.entityKey ?? "default").trim().toLowerCase() || "default";
      if (action.cutoffDate && (!isCalendarDate(action.cutoffDate) || action.cutoffDate > todayVnIso())) {
        observations.push({ tool: "analyze_domain", status: "failed", output: "Ngày chốt không hợp lệ hoặc nằm trong tương lai." });
        return;
      }
      const manifest = resolveOrCreateManifest(deps, execCtx.chatId, domain);
      if (deps.analyticsDb) ensureDefaultPlaybooks(deps.analyticsDb, execCtx.chatId);

      // Plugin-driven live auto-backfill (ZERO hardcoded domain `if/else`!)
      const syncInfo = await maybeAutoBackfillByPlugin(
        deps,
        execCtx.chatId,
        manifest,
        domain,
        entityKey,
        Math.max(action.windowDays ?? 30, 35),
      ).catch(error => {
        if (error instanceof ObservationWriteDenied) throw error;
        return { syncedCount: 0, sourceLabel: undefined };
      });

      const series = loadDomainSeries(
        deps,
        execCtx.chatId,
        manifest,
        domain,
        entityKey,
        action.items || action.cutoffDate ? 365 : Math.max(action.windowDays ?? 60, 60),
      ).filter(row => row.obsDate <= (action.cutoffDate ?? todayVnIso()));
      const playbook = deps.analyticsDb?.getPlaybook(execCtx.chatId, domain);
      const strategies = deps.analyticsDb?.listStrategies(execCtx.chatId, domain) ?? [];
      const activeStrategy = strategies.find((s) => s.role === "champion") ?? strategies[0];
      const recentPreds = deps.analyticsDb?.listPredictions(execCtx.chatId, { domain, entityKey, limit: 10 }) ?? [];
      const lessons =
        deps.analyticsDb?.listExperienceNotes(execCtx.chatId, {
          status: "active",
          domain,
          limit: 5,
        }) ?? [];

      const storeLabel = manifest
        ? manifest.scope === "shared"
          ? `Kho chung .bot/domains/${manifest.domainId}.sqlite`
          : "Kho riêng nhóm"
        : "memory.sqlite";

      const sections: string[] = [
        `=== PHÂN TÍCH CÓ CẤU TRÚC (${domain}/${entityKey} — ${storeLabel}) ===`,
        `Số kỳ dữ liệu chuẩn đã lưu: ${series.length}${series.length > 0 ? ` (${series[0]!.obsDate} → ${series[series.length - 1]!.obsDate})` : ""}${syncInfo.syncedCount > 0 ? ` | Vừa đồng bộ mới +${syncInfo.syncedCount} kỳ thật từ ${syncInfo.sourceLabel}` : ""}`,
      ];

      const effectiveClass = manifest?.domainClass ?? playbook?.domainClass ?? "signal_driven";
      const effectiveTitle = manifest?.title ?? playbook?.title ?? domain;
      const effectiveMethod = manifest?.methodologyMd ?? playbook?.methodologyMd;
      if (effectiveMethod) {
        sections.push(`Loại miền: ${effectiveClass} (${effectiveTitle})`, `Phương pháp chuẩn:\n${effectiveMethod}`);
      }

      const computeMode = manifest?.computeMode ?? (domain === "xsmb" ? "number_pool" : "numeric_series");
      if (action.items) {
        if (computeMode !== "number_pool") {
          observations.push({ tool: "analyze_domain", status: "failed", output: "items chỉ áp dụng cho miền number_pool; hãy chọn miền phù hợp." });
          return;
        }
        const eligibleDates = series.filter(row => row.validated && row.obsDate <= todayVnIso()).map(row => row.obsDate).sort();
        const statistics = computeItemStatistics(series, {
          items: action.items, windowDays: action.windowDays ?? 30,
          cutoffDate: action.cutoffDate ?? eligibleDates.at(-1) ?? todayVnIso(),
        });
        await deps.audit.log({ chatId: execCtx.chatId, userId: execCtx.userId, role: execCtx.role,
          action: "ai:analyze_domain", target: `${domain}:${entityKey}`, status: "allowed",
          detail: `items=${statistics.rows.length} window=${statistics.startDate}:${statistics.cutoffDate} observedDays=${statistics.observedDays} complete=${statistics.complete}` });
        observations.push({ tool: "analyze_domain", status: statistics.complete ? "success" : "partial", output: [
          `THỐNG KÊ TỪ QUAN SÁT CHUẨN: ${domain}/${entityKey}. Lượt xuất hiện khác số ngày có xuất hiện.`,
          "Tất cả dòng chung cửa sổ lịch và ngày chốt. frequencyComplete=false: lượt chỉ là cận dưới; gapExact=false: chỉ dùng gapDaysAtLeast, không suy đoán ngày về gần nhất. Thiếu ngày: đối chiếu nguồn trực tiếp rồi ingest_observation và tính lại; không ghép snippet khác mốc.",
          JSON.stringify(statistics),
        ].join("\n") });
        return;
      }
      const metricsSnapshot: Record<string, unknown> = { sampleCount: series.length };
      let analysisComputed = false;

      if (series.length > 0) {
        const baseDsl = activeStrategy?.dsl ?? {};
        const customWeights =
          action.style === "gap"
            ? { frequency: 0.1, gap: 0.9, recency: 0.0 }
            : action.style === "hot"
              ? { frequency: 0.9, gap: 0.0, recency: 0.3 }
              : undefined;

        if (computeMode === "number_pool") {
          const dsl = strategyDslSchema.parse({
            ...baseDsl,
            mode: "number_pool",
            windowDays: action.windowDays ?? 30,
            ...(customWeights ? { weights: { ...((baseDsl.weights as object | undefined) ?? {}), ...customWeights } } : {}),
          });
          const calc = analyzeNumberPoolSeries(series, dsl);
          const bt = runWalkForwardBacktest(series, dsl);
          analysisComputed = true;
          metricsSnapshot.topPicks = calc.topPicks.map((p) => p.num);
          metricsSnapshot.backtestHitRate = bt.strategyHitRate;
          const gapItems = Object.entries(calc.gapByItem)
            .filter(([, g]) => g >= 10)
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([num]) => buildNumberPoolNeighborGaps(calc.gapByItem, num))
            .filter((x): x is NonNullable<typeof x> => x !== null);
          const detailTargets = gapItems.length > 0
            ? gapItems
            : calc.longestGaps.map((p) => buildNumberPoolNeighborGaps(calc.gapByItem, p.num)).filter((x): x is NonNullable<typeof x> => x !== null);
          sections.push(
            `[TÍNH TOÁN CODE THẬT — cửa sổ ${calc.windowUsed} kỳ, chiến lược=${activeStrategy?.name ?? action.style ?? "balanced"}]`,
            `- Top điểm cao nhất: ${calc.topPicks.map((p) => `${p.num} (tần suất=${p.freq}, gan=${p.gapDays}d, điểm=${p.score})`).join(" | ")}`,
            `- Top nóng nhất: ${calc.hottest.map((p) => `${p.num}(${p.freq})`).join(", ")}`,
            `- Top gan nhất: ${calc.longestGaps.map((p) => `${p.num}(${p.gapDays}d)`).join(", ")}`,
            ...(detailTargets.length > 0
              ? [
                  `- Chi tiết gan & lân cận (từ ma trận 00..99, 0 = đã về kỳ mới nhất):`,
                  ...detailTargets.map(
                    (d) =>
                      `  - ${d.num} (${d.gapDays}) · Trước ${d.prev.num} (${d.prev.gapDays}) · Sau ${d.next.num} (${d.next.gapDays}) · Lộn ${d.reverse.num} (${d.reverse.gapDays})`,
                  ),
                ]
              : []),
            `- Xác suất ngẫu nhiên lý thuyết (1 số/27 giải): ${(calc.theoreticalRandomHitRatePerPick * 100).toFixed(2)}%`,
            `- Backtest ngoài mẫu: ${bt.summary}`,
          );
        } else if (computeMode === "numeric_series") {
          const dsl = strategyDslSchema.parse({
            ...baseDsl,
            mode: "numeric_series",
            windowDays: action.windowDays ?? 30,
          });
          const pField = manifest?.metricSchema.primaryNumericField;
          const normalizedSeries = pField
            ? series.map((row) =>
                row.metrics.value === undefined && row.metrics[pField] !== undefined
                  ? { ...row, metrics: { ...row.metrics, value: Number(row.metrics[pField]) } }
                  : row,
              )
            : series;
          const calc = analyzeNumericSeries(normalizedSeries, dsl);
          const bt = runWalkForwardBacktest(normalizedSeries, dsl);
          if (calc) {
            analysisComputed = true;
            metricsSnapshot.latestValue = calc.latestValue;
            metricsSnapshot.signal = calc.signal;
            metricsSnapshot.momentumPct = calc.momentumPct;
            sections.push(
              `[TÍNH TOÁN CODE THẬT — ${calc.sampleDays} phiên đến ${calc.latestDate}]`,
              `- Giá trị mới nhất: ${calc.latestValue} | SMA ngắn: ${calc.smaShort} | SMA dài: ${calc.smaLong}`,
              `- Momentum: ${calc.momentumPct}% | Biến động (std): ${calc.volatilityStd} | Z-score: ${calc.zScore} | Tín hiệu: ${calc.signal}`,
              `- Backtest ngoài mẫu: ${bt.summary}`,
            );
          } else {
            sections.push("Chưa đủ điểm dữ liệu số hợp lệ để tính xu hướng; chưa hoàn tất phân tích định lượng.");
          }
        } else {
          // `custom_metrics` / generic domain summary
          const latest = series[series.length - 1]!;
          analysisComputed = true;
          metricsSnapshot.latestMetrics = latest.metrics;
          sections.push(
            `[QUAN SÁT GẦN NHẤT (${latest.obsDate})]: ${JSON.stringify(latest.metrics).slice(0, 320)}`,
          );
        }

        // Persist Analysis Report & compute Delta vs Previous Report!
        if (deps.domainRegistry && manifest) {
          const savedReport = deps.domainRegistry.saveAnalysisReport(execCtx.chatId, manifest, {
            entityKey,
            reportDate: todayVnIso(),
            summary: sections.slice(-2).join("\n"),
            metricsSnapshot,
            strategyId: activeStrategy?.id,
          });
          if (savedReport.deltaFromPrev) {
            sections.push(`[SO SÁNH VỚI BÁO CÁO TRƯỚC]: ${savedReport.deltaFromPrev}`);
          }
        }
      } else {
        sections.push(
          `ℹ️ Lĩnh vực \`${domain}\` chưa có quan sát nào. Có thể gọi \`web_search\` / \`fetch_url\` rồi gọi \`ingest_observation\` để nạp số liệu chuẩn vào kho riêng của lĩnh vực này.`,
        );
      }

      if (recentPreds.length > 0) {
        sections.push(
          "[SỔ DỰ ĐOÁN & KÈO GẦN NHẤT]:",
          ...recentPreds.slice(0, 6).map(
            (p) =>
              `- [${p.targetDate}] ${p.authorName}: ${JSON.stringify(p.prediction)} (${p.status}${p.score ? ` -> ${String(p.score.detail ?? JSON.stringify(p.score))}` : ""})`,
          ),
        );
      }

      if (lessons.length > 0) {
        sections.push(
          "[KINH NGHIỆM ĐÃ TỰ RÚT RA CHO LĨNH VỰC NÀY]:",
          ...lessons.map((l) => `- [${l.id}] ${l.lessonText} (+${l.helpedCount}/-${l.regressedCount})`),
        );
      }

      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:analyze_domain",
        target: `${domain}:${entityKey}`,
        status: "allowed",
        detail: `series=${series.length} preds=${recentPreds.length} lessons=${lessons.length}`,
      });

      observations.push({ tool: "analyze_domain", status: analysisComputed ? "success" : "partial", output: sections.join("\n") });
      return;
    }

    case "ingest_observation": {
      if (!deps.analyticsDb && !deps.domainRegistry) {
        observations.push({ tool: "ingest_observation", output: "Analytics Engine chưa được kích hoạt." });
        return;
      }
      const domain = action.domain.trim().toLowerCase();
      const entityKey = (action.entityKey ?? "default").trim().toLowerCase() || "default";
      const manifest = resolveOrCreateManifest(deps, execCtx.chatId, domain);

      const saved = storeDomainObservation(deps, execCtx.chatId, manifest, domain, {
        entityKey,
        obsDate: action.obsDate,
        metrics: action.metrics,
        sourceUrl: action.sourceUrl,
        writer: { kind: "user", role: execCtx.role },
      });

      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:ingest_observation",
        target: `${domain}:${entityKey}:${saved.obsDate}`,
        status: "allowed",
      });
      observations.push({
        tool: "ingest_observation",
        output: `✅ Đã kiểm định Zod & lưu dữ liệu chuẩn [${saved.id}] cho ${domain}/${entityKey} ngày ${saved.obsDate}.`,
      });
      return;
    }

    case "log_prediction": {
      if (!deps.analyticsDb) {
        lines.push("⚠️ Sổ theo dõi dự đoán (Prediction Ledger) chưa được kích hoạt.");
        return;
      }
      const targetDate = action.targetDate?.trim() || todayVnIso();
      const rec = deps.analyticsDb.recordPrediction(execCtx.chatId, {
        domain: action.domain,
        entityKey: action.entityKey ?? "default",
        targetDate,
        authorUserId: execCtx.userId,
        authorName: action.authorName?.trim() || execCtx.displayName,
        strategyId: action.strategyId,
        prediction: action.prediction,
        confidence: action.confidence ?? 0.5,
        rationale: action.rationale ?? "",
      });
      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:log_prediction",
        target: `${rec.domain}:${rec.targetDate}:${rec.id}`,
        status: "allowed",
      });
      lines.push(
        `📒 Đã ghi sổ dự đoán [${rec.id}] (${rec.domain}, ngày ${rec.targetDate}) của ${rec.authorName}: ${JSON.stringify(rec.prediction)}.`,
      );
      return;
    }

    case "evaluate_predictions": {
      if (!deps.analyticsDb) {
        observations.push({ tool: "evaluate_predictions", output: "Prediction Ledger chưa được kích hoạt." });
        return;
      }
      const domain = action.domain.trim().toLowerCase();
      const entityKey = (action.entityKey ?? "default").trim().toLowerCase() || "default";
      const targetDate = action.targetDate?.trim() || todayVnIso();
      const manifest = resolveOrCreateManifest(deps, execCtx.chatId, domain);

      let actualObs = loadDomainSeries(deps, execCtx.chatId, manifest, domain, entityKey, 120).find(
        (o) => o.obsDate === targetDate && o.validated,
      );

      if (action.actualMetrics && Object.keys(action.actualMetrics).length > 0) {
        actualObs = storeDomainObservation(deps, execCtx.chatId, manifest, domain, {
          entityKey,
          obsDate: targetDate,
          metrics: action.actualMetrics,
          sourceUrl: action.sourceUrl,
          writer: { kind: "user", role: execCtx.role },
        });
      } else if (!actualObs && manifest) {
        const plugin = (deps.collectorPlugins ?? defaultPlugins).get(manifest.collectorPlugin);
        if (plugin?.fetchSingleDate) {
          const fetched = await plugin.fetchSingleDate({ manifest, entityKey, targetDate });
          if (fetched) {
            if (fetched.obsDate !== targetDate) {
              throw new Error("Collector trả dữ liệu khác ngày cần đối chiếu.");
            }
            actualObs = storeDomainObservation(deps, execCtx.chatId, manifest, domain, {
              entityKey,
              obsDate: fetched.obsDate,
              metrics: fetched.metrics,
              sourceUrl: fetched.sourceUrl,
              writer: { kind: "collector", plugin },
            });
          }
        }
      }

      if (!actualObs) {
        observations.push({
          tool: "evaluate_predictions",
          output: `Chưa có dữ liệu kết quả thực tế hợp lệ cho ${domain}/${entityKey} ngày ${targetDate} để đối chiếu.`,
        });
        return;
      }

      const pending = deps.analyticsDb.listPredictions(execCtx.chatId, {
        domain,
        entityKey,
        targetDate,
        status: "pending",
        limit: 30,
      });

      const details: string[] = [];
      let hits = 0;
      for (const pred of pending) {
        const evalRes = manifest
          ? evaluatePredictionByManifest(manifest, pred, actualObs)
          : evaluatePredictionAgainstObservation(pred, actualObs);
        deps.analyticsDb.markPredictionEvaluated(
          execCtx.chatId,
          pred.id,
          actualObs.metrics,
          evalRes as unknown as Record<string, unknown>,
        );
        if (evalRes.hit) hits += 1;
        details.push(`- ${pred.authorName} [${pred.id}]: ${evalRes.detail}`);
      }

      // Deep Causal Epistemic vs Aleatoric Gate + Post-Mortem Reflection
      let reflectionSummary = "";
      if (pending.length > 0) {
        if (hits < pending.length && deps.causalEngine && manifest?.domainClass === "iid_random") {
          const causalRes = await deps.causalEngine.diagnoseAndPatchFailure(execCtx.chatId, {
            userId: execCtx.userId,
            speaker: execCtx.displayName,
            userFeedback: `Đối chiếu ${domain} ngày ${targetDate}: ${hits}/${pending.length} trúng.`,
            explicitDomain: domain,
            isPredictionMissOnly: true,
          });
          reflectionSummary = `\n🔬 ${causalRes.patchSummary}`;
        } else if (deps.experienceReflector) {
          const refl = await deps.experienceReflector.reflectOnEvaluatedPredictions(execCtx.chatId, domain);
          reflectionSummary = `\n${refl.summary}`;
        }
      }

      observations.push({
        tool: "evaluate_predictions",
        output:
          pending.length === 0
            ? `Đã có dữ liệu hợp lệ cho ${domain}/${entityKey} ngày ${targetDate}; không có dự đoán pending nào cần chấm.`
            : `Đã đối chiếu ${pending.length} dự đoán (${hits} trúng) cho ${domain} ngày ${targetDate}:\n${details.join("\n")}${reflectionSummary}`,
      });
      return;
    }

    case "improve_strategy": {
      if (!deps.analyticsDb) {
        observations.push({ tool: "improve_strategy", output: "Analytics Engine chưa được kích hoạt." });
        return;
      }
      const domain = action.domain.trim().toLowerCase();
      const entityKey = (action.entityKey ?? "default").trim().toLowerCase() || "default";
      const manifest = resolveOrCreateManifest(deps, execCtx.chatId, domain);
      const inferredMode =
        manifest?.computeMode === "number_pool" || domain === "xsmb" ? "number_pool" : "numeric_series";
      const dsl = strategyDslSchema.parse({
        mode: inferredMode,
        ...action.dsl,
      });

      await maybeAutoBackfillByPlugin(deps, execCtx.chatId, manifest, domain, entityKey, 40).catch(error => {
        if (error instanceof ObservationWriteDenied) throw error;
      });
      const series = loadDomainSeries(deps, execCtx.chatId, manifest, domain, entityKey, 180)
        .filter(row => row.obsDate <= todayVnIso());
      const backtest = runWalkForwardBacktest(series, dsl);
      const saved = deps.analyticsDb.saveStrategy(execCtx.chatId, {
        domain,
        name: action.name.trim(),
        role: "challenger",
        dsl: dsl as unknown as Record<string, unknown>,
        backtest: backtest as unknown as Record<string, unknown>,
        createdBy: execCtx.displayName,
      });

      await deps.audit.log({
        chatId: execCtx.chatId,
        userId: execCtx.userId,
        ...(execCtx.username ? { username: execCtx.username } : {}),
        role: execCtx.role,
        action: "ai:improve_strategy",
        target: `${domain}:${saved.name}:v${saved.version}`,
        status: "allowed",
        detail: `verdict=${backtest.verdict} steps=${backtest.evaluatedSteps}`,
      });

      observations.push({
        tool: "improve_strategy",
        output: [
          `🧪 Đã tạo chiến lược thử nghiệm Challenger [${saved.id}] "${saved.name}" v${saved.version} cho ${domain}:`,
          `- Tham số DSL: ${JSON.stringify(dsl)}`,
          `- Kết quả Walk-Forward Backtest (không look-ahead): ${backtest.summary}`,
          `- Trạng thái: giữ ở vai trò \`challenger\` (Admin duyệt thăng hạng qua \`/strategy\`).`,
        ].join("\n"),
      });
      return;
    }

    case "record_experience": {
      if (!deps.analyticsDb) {
        lines.push("⚠️ Sổ kinh nghiệm tự học chưa được kích hoạt.");
        return;
      }
      const saved = deps.analyticsDb.recordExperienceNote(execCtx.chatId, {
        scope: action.scope ?? "behavioral",
        domain: action.domain ?? "general",
        triggerPattern: action.triggerPattern,
        mistakeSummary: action.mistakeSummary,
        lessonText: action.lessonText,
        confidence: action.confidence ?? 0.8,
      });
      if (!saved) {
        lines.push("ℹ️ Bài học không hợp lệ hoặc bị bộ lọc an toàn/tự giới hạn chặn.");
        return;
      }
      lines.push(`🧠 Đã tự rút kinh nghiệm [${saved.id}] (${saved.domain}): "${saved.lessonText}".`);
      return;
    }

    case "sync_telegram_history": {
      if (!deps.syncTelegramHistory) {
        observations.push({
          tool: "sync_telegram_history",
          status: "failed",
          output: "MTProto Read-Only Observer chưa được bật để đồng bộ lịch sử Telegram.",
        });
        return;
      }
      const res = await deps.syncTelegramHistory(execCtx.chatId, {
        hoursBack: action.hoursBack ?? 48,
        limit: action.limit ?? 120,
      });
      observations.push({
        tool: "sync_telegram_history",
        status: "success",
        output: `📥 Đã đồng bộ lịch sử Telegram (${res.hoursBack}h gần nhất): đọc ${res.fetched} tin, nạp mới ${res.imported} tin bị hụt (bỏ qua ${res.skipped} tin đã có).${res.highlights.length > 0 ? `\nTin nổi bật vừa khôi phục:\n${res.highlights.join("\n")}` : ""}`,
      });
      return;
    }

    case "download_media": {
      if (!deps.downloadGroupMedia) {
        observations.push({
          tool: "download_media",
          status: "failed",
          output: "MTProto Read-Only Observer chưa được bật để tải media lịch sử nhóm.",
        });
        return;
      }
      const res = await deps.downloadGroupMedia(execCtx.chatId, {
        mediaFilter: action.mediaFilter ?? "all",
        limit: action.limit ?? 100,
        resume: action.resume ?? false,
      });
      const mb = (res.totalBytes / (1024 * 1024)).toFixed(2);
      observations.push({
        tool: "download_media",
        status: res.failed > 0 || res.skippedTooLarge > 0 || res.hasMore ? "partial" : "success",
        output: `📥 Hoàn tất tải Media nhóm (${res.mediaFilter}): quét ${res.scanned} mục (${res.pagesFetched} trang), đã lưu mới ${res.downloaded} file (${mb} MB), bỏ qua trùng ${res.skippedDuplicate}, quá lớn ${res.skippedTooLarge}, lỗi ${res.failed}. Thư mục: ${res.folderRel}/.${res.savedPaths.length > 0 ? `\nFile vừa lưu:\n${res.savedPaths.slice(0, 8).map((p) => `- ${p}`).join("\n")}` : ""}`,
      });
      return;
    }
  }
}
