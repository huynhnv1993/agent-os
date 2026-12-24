import type { EgressSanitizer } from "../security/egress-sanitizer.js";
import type { MetricsStore } from "../security/metrics-store.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { CognitiveAssetStore } from "../storage/cognitive-asset-store.js";
import type { GroupMemoryDb } from "../storage/group-memory-db.js";
import type { MemberRosterStore } from "../storage/member-roster.js";
import type { CognitiveAutoCompiler } from "./cognitive-compiler.js";
import type { GroupPulseAnalyzer } from "./group-pulse-analyzer.js";
import type { MemberProfiler } from "./member-profiler.js";

export interface ConsolidationState {
  lastRunWeekKey: string | null;
  lastRunAt: string | null;
  lastSummary?: string | undefined;
}

export interface GroupConsolidationStats {
  chatId: number;
  membersUpdated: number;
  knowledgeDistilled: number;
  decisionsExtracted: number;
  profilesConsolidated: number;
  factsPruned: number;
  kbDeduplicated: number;
  cognitiveActive?: number | undefined;
  cognitiveVerified?: number | undefined;
  cognitivePruned?: number | undefined;
  cognitiveMined?: number | undefined;
  vaultNominees?: Array<{ id: string; title: string; helpedCount: number; fitnessScore: number }> | undefined;
  pulseRefreshed: boolean;
  weeklyInteractions: number;
  weeklyQa: number;
  weeklyNewKb: number;
  openDecisions: number;
  trendLabel: string;
  moodLabel?: string | undefined;
  topOpenDecisions: Array<{ id: string; summary: string; ownerName: string }>;
}

export interface ConsolidationRunReport {
  skipped: boolean;
  reason?: string | undefined;
  weekKey: string;
  ranAt: string;
  groupsProcessed: number;
  groupStats: GroupConsolidationStats[];
  digestText: string;
  ownersNotified: number;
}

export interface MemoryConsolidatorDeps {
  sandbox: SandboxFs;
  memoryDb: GroupMemoryDb;
  cognitiveStore?: CognitiveAssetStore | undefined;
  cognitiveCompiler?: CognitiveAutoCompiler | undefined;
  memberProfiler: MemberProfiler;
  groupPulseAnalyzer: GroupPulseAnalyzer;
  memberRoster: MemberRosterStore;
  metricsStore: MetricsStore;
  egressSanitizer: EgressSanitizer;
  ownerIds: ReadonlySet<number>;
  sendOwnerDm?: ((ownerId: number, text: string) => Promise<void>) | undefined;
  checkIntervalMs?: number | undefined;
  delayBetweenGroupsMs?: number | undefined;
  delayBetweenUsersMs?: number | undefined;
}

const STATE_FILE_REL = ".bot/consolidation-state.json";
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export function getVietnamClock(date: Date = new Date()): {
  weekday: number; // 0 = Sun, 1 = Mon .. 6 = Sat
  hour: number;
  minute: number;
  dateStr: string;
  weekKey: string;
} {
  const vn = new Date(date.getTime() + VN_OFFSET_MS);
  const year = vn.getUTCFullYear();
  const month = vn.getUTCMonth() + 1;
  const day = vn.getUTCDate();
  const weekday = vn.getUTCDay();
  const hour = vn.getUTCHours();
  const minute = vn.getUTCMinutes();

  // Compute ISO week key based on VN calendar date
  const temp = new Date(Date.UTC(year, month - 1, day));
  const isoDay = temp.getUTCDay() || 7;
  temp.setUTCDate(temp.getUTCDate() + 4 - isoDay);
  const yearStart = new Date(Date.UTC(temp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((temp.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  const weekKey = `${temp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;

  const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { weekday, hour, minute, dateStr, weekKey };
}

/**
 * Scheduled every Sunday at or after 23:30 Vietnam time (UTC+7),
 * strictly once per ISO week (guarded by persisted `lastRunWeekKey`).
 */
export function isWeeklyConsolidationDue(
  now: Date,
  lastRunWeekKey: string | null,
): boolean {
  const clock = getVietnamClock(now);
  if (lastRunWeekKey === clock.weekKey) return false;
  return clock.weekday === 0 && (clock.hour > 23 || (clock.hour === 23 && clock.minute >= 30));
}

/**
 * Weekly Memory Consolidator & Private Owner DM Digest:
 * - Catch-up profiling for low-volume members (>= 3 new interactions)
 * - Prunes/deduplicates member `temporalFacts` & group `knowledge_items`
 * - Refreshes per-group `GROUP_PULSE.json`
 * - Sends sanitized executive digest strictly to `OWNER_TELEGRAM_IDS` private DMs
 */
export class MemoryConsolidator {
  private readonly deps: MemoryConsolidatorDeps;
  private readonly checkIntervalMs: number;
  private readonly delayBetweenGroupsMs: number;
  private readonly delayBetweenUsersMs: number;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(deps: MemoryConsolidatorDeps) {
    this.deps = deps;
    this.checkIntervalMs = deps.checkIntervalMs ?? 10 * 60 * 1000;
    this.delayBetweenGroupsMs = deps.delayBetweenGroupsMs ?? 1_500;
    this.delayBetweenUsersMs = deps.delayBetweenUsersMs ?? 1_000;
  }

  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick().catch((err) => {
        console.warn(
          "[MemoryConsolidator] Scheduled tick warning:",
          err instanceof Error ? err.message : err,
        );
      });
    }, this.checkIntervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  public async readState(): Promise<ConsolidationState> {
    if (!(await this.deps.sandbox.exists(STATE_FILE_REL))) {
      return { lastRunWeekKey: null, lastRunAt: null };
    }
    try {
      const raw = await this.deps.sandbox.readTextFile(STATE_FILE_REL);
      const parsed = JSON.parse(raw) as Partial<ConsolidationState>;
      return {
        lastRunWeekKey: typeof parsed.lastRunWeekKey === "string" ? parsed.lastRunWeekKey : null,
        lastRunAt: typeof parsed.lastRunAt === "string" ? parsed.lastRunAt : null,
        ...(typeof parsed.lastSummary === "string" ? { lastSummary: parsed.lastSummary } : {}),
      };
    } catch {
      return { lastRunWeekKey: null, lastRunAt: null };
    }
  }

  private async saveState(state: ConsolidationState): Promise<void> {
    await this.deps.sandbox.writeTextFile(STATE_FILE_REL, `${JSON.stringify(state, null, 2)}\n`);
  }

  public async tick(now: Date = new Date()): Promise<ConsolidationRunReport | null> {
    if (this.running) return null;
    const state = await this.readState();
    if (!isWeeklyConsolidationDue(now, state.lastRunWeekKey)) {
      return null;
    }
    return this.runWeeklyConsolidation({ force: false, sendDigest: true, now });
  }

  public async runWeeklyConsolidation(options?: {
    force?: boolean | undefined;
    sendDigest?: boolean | undefined;
    now?: Date | undefined;
  }): Promise<ConsolidationRunReport> {
    const now = options?.now ?? new Date();
    const clock = getVietnamClock(now);
    const force = options?.force ?? false;
    const sendDigest = options?.sendDigest ?? true;

    if (this.running) {
      return {
        skipped: true,
        reason: "Đang có một tiến trình hợp nhất bộ nhớ khác đang chạy.",
        weekKey: clock.weekKey,
        ranAt: now.toISOString(),
        groupsProcessed: 0,
        groupStats: [],
        digestText: "",
        ownersNotified: 0,
      };
    }

    const prevState = await this.readState();
    if (!force && prevState.lastRunWeekKey === clock.weekKey) {
      return {
        skipped: true,
        reason: `Tuần ${clock.weekKey} đã được hợp nhất lúc ${prevState.lastRunAt ?? "trước đó"}.`,
        weekKey: clock.weekKey,
        ranAt: now.toISOString(),
        groupsProcessed: 0,
        groupStats: [],
        digestText: "",
        ownersNotified: 0,
      };
    }

    this.running = true;
    try {
      const groupIds = (await this.deps.memoryDb.listKnownGroupIds()).filter((id) => id < 0);
      const sevenDaysAgoIso = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const groupStats: GroupConsolidationStats[] = [];

      for (let i = 0; i < groupIds.length; i += 1) {
        const chatId = groupIds[i]!;
        const members = await this.deps.memberRoster.getMembers(chatId);
        const nameById = new Map(
          members.map((m) => [m.userId, m.username ? `@${m.username}` : m.displayName]),
        );

        // 1. Catch-up low-volume members (>= 3 new interactions)
        const profileResults = await this.deps.memberProfiler.analyzeGroup(
          chatId,
          (uid) => nameById.get(uid),
          3,
          this.delayBetweenUsersMs,
        );
        let membersUpdated = 0;
        let knowledgeDistilled = 0;
        let decisionsExtracted = 0;
        for (const r of profileResults) {
          if (r.status === "updated") {
            membersUpdated += 1;
            knowledgeDistilled += r.distilledCount;
            decisionsExtracted += r.decisionsExtracted ?? 0;
          }
        }

        // 2. Consolidate & prune member INSIGHTS
        const pruned = await this.deps.memoryDb.pruneAndConsolidateMemberInsights(chatId);

        // 3. Deduplicate active knowledge_items + Sleep-Time Darwinian Prune for Cognitive OS (Audit M-2)
        const kbDeduplicated = await this.deps.memoryDb.deduplicateKnowledgeItems(chatId);
        let cognitiveActive: number | undefined;
        let cognitiveVerified: number | undefined;
        let cognitivePruned: number | undefined;
        let cognitiveMined: number | undefined;
        let vaultNominees: GroupConsolidationStats["vaultNominees"];
        if (this.deps.cognitiveCompiler) {
          try {
            const mined = await this.deps.cognitiveCompiler.mineGroupPassiveSources(chatId, {
              memoryDb: this.deps.memoryDb,
              sinceDays: 7,
              maxNewAssets: 3,
            });
            cognitiveMined = mined.created + mined.enriched;
          } catch {
            // Non-fatal
          }
        }
        if (this.deps.cognitiveStore) {
          const cogPrune = this.deps.cognitiveStore.runEvolutionaryPrune(chatId);
          const cogStats = this.deps.cognitiveStore.getStats(chatId);
          cognitivePruned = cogPrune.prunedCount;
          cognitiveActive = cogStats.groupTotal;
          cognitiveVerified =
            (cogStats.groupByLifecycle.verified ?? 0) + (cogStats.groupByLifecycle.canonical ?? 0);
          const nominees = this.deps.cognitiveStore.listVaultNominationCandidates(chatId, 5);
          // Report nominations only. Usefulness feedback is neither transfer validation
          // nor permission to publish group knowledge into a cross-group vault.
          if (nominees.length > 0) {
            vaultNominees = nominees.slice(0, 3).map((n) => ({
              id: n.id,
              title: n.title,
              helpedCount: n.helpedCount,
              fitnessScore: n.fitnessScore,
            }));
          }
        }

        // 4. Refresh GROUP_PULSE.json & compute analytics
        const pulseRes = await this.deps.groupPulseAnalyzer.analyzeGroupPulse(chatId, {
          force: true,
        });

        // 5. Collect weekly counts & open decisions
        const counts = this.deps.memoryDb.getGroupActivityCounts(chatId, sevenDaysAgoIso);
        const openDecisions = this.deps.memoryDb.listDecisions(chatId, {
          status: "open",
          limit: 5,
        });

        groupStats.push({
          chatId,
          membersUpdated,
          knowledgeDistilled,
          decisionsExtracted,
          profilesConsolidated: pruned.profilesConsolidated,
          factsPruned: pruned.factsPruned,
          kbDeduplicated,
          ...(cognitiveActive !== undefined ? { cognitiveActive } : {}),
          ...(cognitiveVerified !== undefined ? { cognitiveVerified } : {}),
          ...(cognitivePruned !== undefined ? { cognitivePruned } : {}),
          ...(cognitiveMined !== undefined ? { cognitiveMined } : {}),
          ...(vaultNominees && vaultNominees.length > 0 ? { vaultNominees } : {}),
          pulseRefreshed: Boolean(pulseRes.pulse && !pulseRes.cached),
          weeklyInteractions: counts.totalInteractions,
          weeklyQa: counts.qaCount,
          weeklyNewKb: counts.kbCount,
          openDecisions: counts.openDecisions,
          trendLabel: pulseRes.analytics.trendLabel,
          moodLabel: pulseRes.pulse?.moodThermometer.label,
          topOpenDecisions: openDecisions.map((d) => ({
            id: d.id,
            summary: d.summary,
            ownerName: d.ownerName,
          })),
        });

        if (this.delayBetweenGroupsMs > 0 && i < groupIds.length - 1) {
          await new Promise((r) => setTimeout(r, this.delayBetweenGroupsMs));
        }
      }

      const rawDigest = this.formatWeeklyDigest(clock.weekKey, clock.dateStr, groupStats);
      const digestText = this.deps.egressSanitizer.sanitize(rawDigest, {
        stripInternalBotPaths: true,
      });

      await this.saveState({
        lastRunWeekKey: clock.weekKey,
        lastRunAt: now.toISOString(),
        lastSummary: `${groupStats.length} nhóm | ${groupStats.reduce((a, g) => a + g.membersUpdated, 0)} hồ sơ cập nhật`,
      });

      let ownersNotified = 0;
      if (sendDigest && this.deps.sendOwnerDm && this.deps.ownerIds.size > 0) {
        for (const ownerId of this.deps.ownerIds) {
          if (!Number.isSafeInteger(ownerId) || ownerId <= 0) continue;
          try {
            await this.deps.sendOwnerDm(ownerId, digestText);
            ownersNotified += 1;
          } catch (err) {
            console.warn(
              `[MemoryConsolidator] Could not deliver Weekly Digest to owner DM ${ownerId}:`,
              err instanceof Error ? err.message : err,
            );
          }
        }
      }

      return {
        skipped: false,
        weekKey: clock.weekKey,
        ranAt: now.toISOString(),
        groupsProcessed: groupStats.length,
        groupStats,
        digestText,
        ownersNotified,
      };
    } finally {
      this.running = false;
    }
  }

  private formatWeeklyDigest(
    weekKey: string,
    dateStr: string,
    groupStats: GroupConsolidationStats[],
  ): string {
    const globalMetrics = this.deps.metricsStore.getStats(undefined);
    const errRate =
      globalMetrics.turns > 0
        ? `${Math.round((globalMetrics.errors / globalMetrics.turns) * 100)}%`
        : "0%";

    const lines: string[] = [
      `🗞️ BÁO CÁO HỢP NHẤT BỘ NHỚ TUẦN ${weekKey} (${dateStr}, giờ VN)`,
      "",
      `🤖 Sức khoẻ bot toàn hệ thống:`,
      `• Lượt xử lý: ${globalMetrics.turns} | Lỗi: ${globalMetrics.errors} (${errRate}) | P95: ${(globalMetrics.p95Ms / 1000).toFixed(1)}s`,
      `• Số nhóm đã hợp nhất: ${groupStats.length}`,
    ];

    if (groupStats.length === 0) {
      lines.push("", "ℹ️ Hiện chưa có nhóm nào có dữ liệu cần hợp nhất.");
      return lines.join("\n");
    }

    for (const g of groupStats) {
      lines.push(
        "",
        `━━ Nhóm ${g.chatId} ━━`,
        `• 7 ngày qua: ${g.weeklyInteractions} tin hiệu (${g.weeklyQa} Q&A) — xu hướng: ${g.trendLabel}${g.moodLabel ? ` | Không khí: ${g.moodLabel}` : ""}`,
        `• Hợp nhất: +${g.membersUpdated} hồ sơ catch-up | +${g.knowledgeDistilled} KB mới | +${g.decisionsExtracted} kèo/quyết định`,
        `• Dọn dẹp: ${g.profilesConsolidated} hồ sơ tỉa (${g.factsPruned} fact trùng) | ${g.kbDeduplicated} KB trùng đã gộp | Pulse: ${g.pulseRefreshed ? "đã làm mới" : "giữ cache"}`,
        ...(g.cognitiveActive !== undefined
          ? [
              `• Tiến hóa Cognitive OS: ${g.cognitiveActive} tài sản (${g.cognitiveVerified ?? 0} verified/canonical) | Khai thác thụ động: +${g.cognitiveMined ?? 0} | Tự đào thải: ${g.cognitivePruned ?? 0}`,
            ]
          : []),
        ...(g.vaultNominees && g.vaultNominees.length > 0
          ? [
              `• 🌍 Đề cử lên Global Vault (dùng \`/brain nominees\` để duyệt 1 chạm):`,
              ...g.vaultNominees.map(
                (v) => `  - [${v.id}] ${v.title.slice(0, 75)} (helped=+${v.helpedCount}, fit=${v.fitnessScore})`,
              ),
            ]
          : []),
        `• Việc/Kèo đang mở: ${g.openDecisions}`,
      );
      for (const d of g.topOpenDecisions.slice(0, 3)) {
        lines.push(`  - [${d.id}] ${d.summary.slice(0, 90)} (${d.ownerName})`);
      }
    }

    lines.push("", "💡 Mẹo: Gõ /consolidate trong DM này bất cứ lúc nào để hợp nhất & xem báo cáo ngay.");
    return lines.join("\n");
  }
}
