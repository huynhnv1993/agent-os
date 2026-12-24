import type { SandboxFs } from "../security/sandbox-fs.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import type { MemberRosterStore } from "./member-roster.js";

export type ActivityRankingRange = "today" | "yesterday" | "7d" | "30d";

export interface ActivityRankingEntry {
  rank: number;
  userId: number;
  label: string;
  messageCount: number;
  textCount: number;
  mediaCount: number;
}

export interface ActivityRankingReport {
  chatId: number;
  range: ActivityRankingRange;
  rangeLabel: string;
  source: "transcript" | "interactions";
  totalMessages: number;
  activeMembers: number;
  entries: ActivityRankingEntry[];
  generatedAt: string;
}

function normalizeVnSimple(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

/**
 * Deterministic group RULES.md checker: returns true if an Admin/Owner explicitly added
 * a group rule restricting regular members from viewing activity rankings / interaction stats.
 */
export function isRankingRestrictedForMembersByRules(rulesMarkdown: string): boolean {
  if (!rulesMarkdown.trim()) return false;
  const lines = rulesMarkdown.split(/\r?\n/);
  const topicRegex =
    /(?:xep hang|bang xep hang|top chat|topchat|thong ke|tuong tac nhieu|dem tin nhan|activity ranking|tong hop tuong tac)/i;
  const restrictRegex =
    /(?:chi admin|chi owner|chi chu nhom|khong cho member|cam member|chan member|khong duoc xem|khong cho thanh vien|cam thanh vien|gioi han admin|siet quyen|siet lai)/i;

  for (const rawLine of lines) {
    const line = normalizeVnSimple(rawLine.trim());
    if (!line || line.startsWith("#")) continue;
    if (topicRegex.test(line) && restrictRegex.test(line)) {
      return true;
    }
  }
  return false;
}

function formatUtcDateSlug(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function resolveVietnamRangeWindow(
  range: ActivityRankingRange,
  nowMs: number,
): { startMs: number; endMs: number; label: string } {
  const vnNow = new Date(nowMs + VN_OFFSET_MS);
  const y = vnNow.getUTCFullYear();
  const m = vnNow.getUTCMonth();
  const d = vnNow.getUTCDate();
  const hh = String(vnNow.getUTCHours()).padStart(2, "0");
  const mm = String(vnNow.getUTCMinutes()).padStart(2, "0");
  const vnTodayStartMs = Date.UTC(y, m, d, 0, 0, 0, 0) - VN_OFFSET_MS;
  const vnDateLabel = `${String(d).padStart(2, "0")}/${String(m + 1).padStart(2, "0")}/${y}`;

  if (range === "today") {
    return {
      startMs: vnTodayStartMs,
      endMs: nowMs,
      label: `hôm nay ${vnDateLabel} (00:00 → ${hh}:${mm} giờ VN)`,
    };
  }
  if (range === "yesterday") {
    const yStart = vnTodayStartMs - 24 * 60 * 60 * 1000;
    const yEnd = vnTodayStartMs - 1;
    const yVn = new Date(yStart + VN_OFFSET_MS);
    const yLabel = `${String(yVn.getUTCDate()).padStart(2, "0")}/${String(yVn.getUTCMonth() + 1).padStart(2, "0")}/${yVn.getUTCFullYear()}`;
    return {
      startMs: yStart,
      endMs: yEnd,
      label: `hôm qua ${yLabel} (cả ngày giờ VN)`,
    };
  }
  const days = range === "30d" ? 30 : 7;
  return {
    startMs: nowMs - days * 24 * 60 * 60 * 1000,
    endMs: nowMs,
    label: `${days} ngày gần nhất (đến ${hh}:${mm} ${vnDateLabel} giờ VN)`,
  };
}

export type ActivityTimeBucket = "sáng sớm (05–08h)" | "hành chính (08–18h)" | "buổi tối (18–23h)" | "cú đêm (23–05h)";

export interface SocialEdge {
  fromUserId: number;
  fromLabel: string;
  toUserId: number;
  toLabel: string;
  replies: number;
  mentions: number;
  weight: number;
}

export interface SocialPair {
  memberA: string;
  memberB: string;
  replies: number;
  mentions: number;
  score: number;
}

export interface SocialHub {
  userId: number;
  label: string;
  inWeight: number;
  outWeight: number;
  totalWeight: number;
  uniquePartners: number;
}

export interface MemberActivitySummary {
  userId: number;
  label: string;
  totalMessages: number;
  qaCount: number;
  signalCount: number;
  dominantBucket: ActivityTimeBucket;
}

export interface GroupAnalyticsReport {
  chatId: number;
  windowDays: number;
  totalEventsInWindow: number;
  qaEventsInWindow: number;
  signalEventsInWindow: number;
  uniqueActiveMembers: number;
  last7DaysCount: number;
  prev7DaysCount: number;
  trendPercent: number | null;
  trendLabel: string;
  hourlyCountsVn: number[];
  weekdayCountsVn: number[];
  peakHours: Array<{ hour: number; label: string; count: number }>;
  peakWeekdays: Array<{ dayIndex: number; label: string; count: number }>;
  topContributors: MemberActivitySummary[];
  directedEdges: SocialEdge[];
  topPairs: SocialPair[];
  hubs: SocialHub[];
  generatedAt: string;
}

const WEEKDAY_LABELS_VN = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"] as const;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

function getVnHourAndWeekday(isoTimestamp: string): { hour: number; weekday: number; ms: number } | null {
  const ms = Date.parse(isoTimestamp);
  if (!Number.isFinite(ms)) return null;
  const vnDate = new Date(ms + VN_OFFSET_MS);
  return {
    hour: vnDate.getUTCHours(),
    weekday: vnDate.getUTCDay(),
    ms,
  };
}

function classifyHourBucket(hour: number): ActivityTimeBucket {
  if (hour >= 5 && hour < 8) return "sáng sớm (05–08h)";
  if (hour >= 8 && hour < 18) return "hành chính (08–18h)";
  if (hour >= 18 && hour < 23) return "buổi tối (18–23h)";
  return "cú đêm (23–05h)";
}

function describeTrend(last7: number, prev7: number): { trendPercent: number | null; trendLabel: string } {
  if (last7 === 0 && prev7 === 0) {
    return { trendPercent: 0, trendLabel: "chưa có dữ liệu" };
  }
  if (prev7 === 0) {
    return { trendPercent: null, trendLabel: "mới khởi động" };
  }
  const pct = Math.round(((last7 - prev7) / prev7) * 100);
  if (pct >= 30) return { trendPercent: pct, trendLabel: `tăng mạnh (+${pct}%)` };
  if (pct >= 10) return { trendPercent: pct, trendLabel: `tăng nhẹ (+${pct}%)` };
  if (pct <= -30) return { trendPercent: pct, trendLabel: `giảm mạnh (${pct}%)` };
  if (pct <= -10) return { trendPercent: pct, trendLabel: `giảm nhẹ (${pct}%)` };
  return { trendPercent: pct, trendLabel: `ổn định (${pct >= 0 ? `+${pct}` : pct}%)` };
}

/**
 * Zero-AI deterministic SQLite analytics engine for a single Telegram group:
 * - Vietnam (UTC+7) hourly & weekday cadence + 7-day momentum trend
 * - Directed & undirected Social Interaction Graph (reply +2, @mention +1)
 * - Strictly respects per-group isolation and member `/myprofile optout`.
 */
export class GroupAnalyticsService {
  private readonly memoryDb: GroupMemoryDb;
  private readonly memberRoster: MemberRosterStore | undefined;
  private readonly sandbox: SandboxFs | undefined;

  constructor(
    memoryDb: GroupMemoryDb,
    memberRoster?: MemberRosterStore,
    sandbox?: SandboxFs,
  ) {
    this.memoryDb = memoryDb;
    this.memberRoster = memberRoster;
    this.sandbox = sandbox;
  }

  public async computeGroupAnalytics(
    chatId: number,
    options?: { windowDays?: number | undefined; now?: Date | undefined },
  ): Promise<GroupAnalyticsReport> {
    const windowDays = Math.max(1, Math.min(90, options?.windowDays ?? 30));
    const nowMs = (options?.now ?? new Date()).getTime();
    const windowStartMs = nowMs - windowDays * 24 * 60 * 60 * 1000;
    const last7StartMs = nowMs - 7 * 24 * 60 * 60 * 1000;
    const prev7StartMs = nowMs - 14 * 24 * 60 * 60 * 1000;
    const sinceIso = new Date(Math.min(windowStartMs, prev7StartMs)).toISOString();

    const optedOut = this.memoryDb.listOptedOutUserIds(chatId);
    const events = this.memoryDb.listInteractionEventsForAnalytics(chatId, sinceIso, 5000);
    const roster = this.memberRoster ? await this.memberRoster.getMembers(chatId) : [];

    // Build label & username resolution maps (strictly inside THIS group)
    const labelById = new Map<number, string>();
    const userIdByUsername = new Map<string, number>();

    for (const m of roster) {
      if (optedOut.has(m.userId)) continue;
      const label = m.username ? `@${m.username}` : m.displayName;
      labelById.set(m.userId, label);
      if (m.username) {
        userIdByUsername.set(m.username.replace(/^@/, "").toLowerCase(), m.userId);
      }
    }

    for (const ev of events) {
      if (optedOut.has(ev.userId)) continue;
      if (!labelById.has(ev.userId)) {
        labelById.set(ev.userId, ev.speaker);
      }
      if (ev.speaker.startsWith("@")) {
        const uname = ev.speaker.slice(1).toLowerCase();
        if (!userIdByUsername.has(uname)) {
          userIdByUsername.set(uname, ev.userId);
        }
      }
    }

    const hourlyCountsVn = Array.from({ length: 24 }, () => 0);
    const weekdayCountsVn = Array.from({ length: 7 }, () => 0);
    let totalEventsInWindow = 0;
    let qaEventsInWindow = 0;
    let signalEventsInWindow = 0;
    let last7DaysCount = 0;
    let prev7DaysCount = 0;

    const memberStats = new Map<
      number,
      {
        qa: number;
        signal: number;
        buckets: Map<ActivityTimeBucket, number>;
      }
    >();
    const edgeMap = new Map<
      string,
      { fromUserId: number; toUserId: number; replies: number; mentions: number }
    >();

    const addEdge = (fromUserId: number, toUserId: number, kind: "reply" | "mention"): void => {
      if (fromUserId === toUserId) return;
      if (optedOut.has(fromUserId) || optedOut.has(toUserId)) return;
      const key = `${fromUserId}->${toUserId}`;
      const cur = edgeMap.get(key) ?? { fromUserId, toUserId, replies: 0, mentions: 0 };
      if (kind === "reply") cur.replies += 1;
      else cur.mentions += 1;
      edgeMap.set(key, cur);
    };

    for (const ev of events) {
      if (optedOut.has(ev.userId)) continue;
      const parsed = getVnHourAndWeekday(ev.createdAt);
      if (!parsed) continue;

      if (parsed.ms >= last7StartMs && parsed.ms <= nowMs) {
        last7DaysCount += 1;
      } else if (parsed.ms >= prev7StartMs && parsed.ms < last7StartMs) {
        prev7DaysCount += 1;
      }

      if (parsed.ms < windowStartMs || parsed.ms > nowMs) continue;

      totalEventsInWindow += 1;
      if (ev.kind === "qa") qaEventsInWindow += 1;
      else signalEventsInWindow += 1;

      hourlyCountsVn[parsed.hour] = (hourlyCountsVn[parsed.hour] ?? 0) + 1;
      weekdayCountsVn[parsed.weekday] = (weekdayCountsVn[parsed.weekday] ?? 0) + 1;

      const ms = memberStats.get(ev.userId) ?? {
        qa: 0,
        signal: 0,
        buckets: new Map<ActivityTimeBucket, number>(),
      };
      if (ev.kind === "qa") ms.qa += 1;
      else ms.signal += 1;
      const bucket = classifyHourBucket(parsed.hour);
      ms.buckets.set(bucket, (ms.buckets.get(bucket) ?? 0) + 1);
      memberStats.set(ev.userId, ms);

      if (ev.replyToUserId && ev.replyToUserId > 0) {
        addEdge(ev.userId, ev.replyToUserId, "reply");
      }
      for (const uname of ev.mentionedUsers) {
        const targetId = userIdByUsername.get(uname.toLowerCase());
        if (targetId) {
          addEdge(ev.userId, targetId, "mention");
        }
      }
    }

    const resolveLabel = (uid: number): string => labelById.get(uid) ?? `User#${uid}`;

    const peakHours = hourlyCountsVn
      .map((count, hour) => ({
        hour,
        label: `${String(hour).padStart(2, "0")}:00–${String((hour + 1) % 24).padStart(2, "0")}:00`,
        count,
      }))
      .filter((h) => h.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3);

    const peakWeekdays = weekdayCountsVn
      .map((count, dayIndex) => ({
        dayIndex,
        label: WEEKDAY_LABELS_VN[dayIndex] ?? `D${dayIndex}`,
        count,
      }))
      .filter((d) => d.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 3);

    const topContributors: MemberActivitySummary[] = [...memberStats.entries()]
      .map(([userId, st]) => {
        let dominantBucket: ActivityTimeBucket = "hành chính (08–18h)";
        let bestCount = -1;
        for (const [b, cnt] of st.buckets.entries()) {
          if (cnt > bestCount) {
            bestCount = cnt;
            dominantBucket = b;
          }
        }
        return {
          userId,
          label: resolveLabel(userId),
          totalMessages: st.qa + st.signal,
          qaCount: st.qa,
          signalCount: st.signal,
          dominantBucket,
        };
      })
      .sort((a, b) => b.totalMessages - a.totalMessages)
      .slice(0, 8);

    const directedEdges: SocialEdge[] = [...edgeMap.values()]
      .map((e) => ({
        fromUserId: e.fromUserId,
        fromLabel: resolveLabel(e.fromUserId),
        toUserId: e.toUserId,
        toLabel: resolveLabel(e.toUserId),
        replies: e.replies,
        mentions: e.mentions,
        weight: e.replies * 2 + e.mentions,
      }))
      .sort((a, b) => b.weight - a.weight);

    // Undirected strong pairs
    const pairMap = new Map<
      string,
      { idA: number; idB: number; replies: number; mentions: number; score: number }
    >();
    const hubMap = new Map<
      number,
      { inWeight: number; outWeight: number; partners: Set<number> }
    >();

    for (const edge of directedEdges) {
      const idA = Math.min(edge.fromUserId, edge.toUserId);
      const idB = Math.max(edge.fromUserId, edge.toUserId);
      const pKey = `${idA}:${idB}`;
      const pair = pairMap.get(pKey) ?? { idA, idB, replies: 0, mentions: 0, score: 0 };
      pair.replies += edge.replies;
      pair.mentions += edge.mentions;
      pair.score += edge.weight;
      pairMap.set(pKey, pair);

      const fromHub = hubMap.get(edge.fromUserId) ?? {
        inWeight: 0,
        outWeight: 0,
        partners: new Set<number>(),
      };
      fromHub.outWeight += edge.weight;
      fromHub.partners.add(edge.toUserId);
      hubMap.set(edge.fromUserId, fromHub);

      const toHub = hubMap.get(edge.toUserId) ?? {
        inWeight: 0,
        outWeight: 0,
        partners: new Set<number>(),
      };
      toHub.inWeight += edge.weight;
      toHub.partners.add(edge.fromUserId);
      hubMap.set(edge.toUserId, toHub);
    }

    const topPairs: SocialPair[] = [...pairMap.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 6)
      .map((p) => ({
        memberA: resolveLabel(p.idA),
        memberB: resolveLabel(p.idB),
        replies: p.replies,
        mentions: p.mentions,
        score: p.score,
      }));

    const hubs: SocialHub[] = [...hubMap.entries()]
      .map(([userId, h]) => ({
        userId,
        label: resolveLabel(userId),
        inWeight: h.inWeight,
        outWeight: h.outWeight,
        totalWeight: h.inWeight + h.outWeight,
        uniquePartners: h.partners.size,
      }))
      .sort((a, b) => b.totalWeight - a.totalWeight)
      .slice(0, 5);

    const { trendPercent, trendLabel } = describeTrend(last7DaysCount, prev7DaysCount);

    return {
      chatId,
      windowDays,
      totalEventsInWindow,
      qaEventsInWindow,
      signalEventsInWindow,
      uniqueActiveMembers: memberStats.size,
      last7DaysCount,
      prev7DaysCount,
      trendPercent,
      trendLabel,
      hourlyCountsVn,
      weekdayCountsVn,
      peakHours,
      peakWeekdays,
      topContributors,
      directedEdges: directedEdges.slice(0, 20),
      topPairs,
      hubs,
      generatedAt: new Date(nowMs).toISOString(),
    };
  }

  public formatAnalyticsSummary(report: GroupAnalyticsReport): string {
    const lines: string[] = [
      `📊 Nhịp hoạt động (${report.windowDays} ngày qua, giờ VN UTC+7):`,
      `- Tổng tương tác tín hiệu: ${report.totalEventsInWindow} (${report.qaEventsInWindow} Q&A | ${report.signalEventsInWindow} tin nhắn nhóm) từ ${report.uniqueActiveMembers} thành viên`,
      `- Động lực 7 ngày gần nhất: ${report.last7DaysCount} vs ${report.prev7DaysCount} tuần trước (${report.trendLabel})`,
    ];

    if (report.peakHours.length > 0) {
      lines.push(
        `- Khung giờ vàng: ${report.peakHours.map((h) => `${h.label} (${h.count})`).join(", ")}`,
      );
    }
    if (report.peakWeekdays.length > 0) {
      lines.push(
        `- Ngày sôi nổi nhất: ${report.peakWeekdays.map((d) => `${d.label} (${d.count})`).join(", ")}`,
      );
    }

    if (report.topContributors.length > 0) {
      lines.push("", "👥 Thành viên hoạt động nổi bật:");
      for (const c of report.topContributors.slice(0, 6)) {
        lines.push(
          `• ${c.label}: ${c.totalMessages} mục (${c.qaCount} Q&A) — hay online ${c.dominantBucket}`,
        );
      }
    }

    if (report.topPairs.length > 0) {
      lines.push("", "🕸️ Cặp đôi tương tác mạnh (Social Graph):");
      for (const p of report.topPairs.slice(0, 5)) {
        lines.push(
          `• ${p.memberA} ↔ ${p.memberB}: điểm ${p.score} (${p.replies} reply, ${p.mentions} @tag)`,
        );
      }
    }

    if (report.hubs.length > 0) {
      lines.push(
        "",
        `🌟 Hạt nhân kết nối (Hubs): ${report.hubs
          .slice(0, 4)
          .map((h) => `${h.label} (${h.uniquePartners} người, điểm ${h.totalWeight})`)
          .join(", ")}`,
      );
    }

    return lines.join("\n");
  }

  /**
   * Zero-AI exact message count leaderboard for a Vietnam (UTC+7) time window (`today`, `yesterday`, `7d`, `30d`).
   * Reads raw `transcript-YYYY-MM-DD.jsonl` files spanning the exact UTC date boundary so Vietnam 00:00–06:59
   * messages are never missed; falls back to SQLite `interactions` if transcript files are absent.
   * Respects per-group isolation and `/myprofile optout`.
   */
  public async computeActivityRanking(
    chatId: number,
    options?: { range?: ActivityRankingRange | undefined; now?: Date | undefined },
  ): Promise<ActivityRankingReport> {
    const range: ActivityRankingRange = options?.range ?? "today";
    const nowMs = (options?.now ?? new Date()).getTime();
    const { startMs, endMs, label: rangeLabel } = resolveVietnamRangeWindow(range, nowMs);

    const optedOut = this.memoryDb.listOptedOutUserIds(chatId);
    const roster = this.memberRoster ? await this.memberRoster.getMembers(chatId) : [];
    const labelById = new Map<number, string>();
    for (const m of roster) {
      if (optedOut.has(m.userId)) continue;
      labelById.set(m.userId, m.username ? `@${m.username}` : m.displayName);
    }

    const counts = new Map<
      number,
      { label: string; total: number; text: number; media: number }
    >();
    let source: "transcript" | "interactions" = "interactions";
    let readAnyTranscriptFile = false;

    if (this.sandbox) {
      const groupPrefix = `.bot/groups/${String(chatId).replace("-", "m")}`;
      const utcDates = new Set<string>();
      const dayMs = 24 * 60 * 60 * 1000;
      for (let cursor = startMs; cursor <= endMs + dayMs; cursor += dayMs) {
        utcDates.add(formatUtcDateSlug(Math.min(cursor, endMs)));
      }
      utcDates.add(formatUtcDateSlug(startMs));
      utcDates.add(formatUtcDateSlug(endMs));

      for (const dateSlug of [...utcDates].sort()) {
        const rel = `${groupPrefix}/transcript-${dateSlug}.jsonl`;
        if (!(await this.sandbox.exists(rel))) continue;
        readAnyTranscriptFile = true;
        const raw = await this.sandbox.readTextFile(rel);
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          let parsed: {
            timestamp?: string;
            userId?: number;
            speaker?: string;
            kind?: string;
          };
          try {
            parsed = JSON.parse(line) as typeof parsed;
          } catch {
            continue;
          }
          const uid = parsed.userId;
          if (typeof uid !== "number" || !Number.isSafeInteger(uid) || uid <= 0) continue;
          if (optedOut.has(uid)) continue;
          const tsMs = parsed.timestamp ? Date.parse(parsed.timestamp) : NaN;
          if (!Number.isFinite(tsMs) || tsMs < startMs || tsMs > endMs) continue;

          const label = labelById.get(uid) ?? parsed.speaker?.trim() ?? `User#${uid}`;
          const cur = counts.get(uid) ?? { label, total: 0, text: 0, media: 0 };
          cur.total += 1;
          if (parsed.kind === "text") cur.text += 1;
          else cur.media += 1;
          counts.set(uid, cur);
        }
      }
      if (readAnyTranscriptFile) {
        source = "transcript";
      }
    }

    if (!readAnyTranscriptFile) {
      const events = this.memoryDb.listInteractionEventsForAnalytics(
        chatId,
        new Date(startMs).toISOString(),
        5000,
      );
      for (const ev of events) {
        if (optedOut.has(ev.userId)) continue;
        const tsMs = Date.parse(ev.createdAt);
        if (!Number.isFinite(tsMs) || tsMs < startMs || tsMs > endMs) continue;
        const label = labelById.get(ev.userId) ?? ev.speaker;
        const cur = counts.get(ev.userId) ?? { label, total: 0, text: 0, media: 0 };
        cur.total += 1;
        cur.text += 1;
        counts.set(ev.userId, cur);
      }
    }

    const sorted = [...counts.entries()]
      .sort((a, b) => b[1].total - a[1].total || a[1].label.localeCompare(b[1].label))
      .map(([userId, st], idx): ActivityRankingEntry => ({
        rank: idx + 1,
        userId,
        label: st.label,
        messageCount: st.total,
        textCount: st.text,
        mediaCount: st.media,
      }));

    const totalMessages = sorted.reduce((acc, e) => acc + e.messageCount, 0);

    return {
      chatId,
      range,
      rangeLabel,
      source,
      totalMessages,
      activeMembers: sorted.length,
      entries: sorted,
      generatedAt: new Date(nowMs).toISOString(),
    };
  }

  public formatActivityRanking(report: ActivityRankingReport): string {
    if (report.entries.length === 0) {
      return `📊 Bảng xếp hạng tương tác (${report.rangeLabel}):\nChưa ghi nhận tin nhắn nào của thành viên trong khoảng thời gian này.`;
    }

    const medals = ["🥇", "🥈", "🥉"];
    const lines: string[] = [
      `🏆 BẢNG XẾP HẠNG TƯƠNG TÁC NHÓM (${report.rangeLabel})`,
      `• Tổng cộng: ${report.totalMessages} tin nhắn từ ${report.activeMembers} thành viên${report.source === "transcript" ? " (đếm đầy đủ từ nhật ký nhóm)" : " (từ dữ liệu tín hiệu)"}`,
      "",
    ];

    for (const e of report.entries.slice(0, 20)) {
      const prefix = medals[e.rank - 1] ?? `${e.rank}.`;
      const detail = e.mediaCount > 0 ? ` (${e.textCount} chữ, ${e.mediaCount} media)` : "";
      lines.push(`${prefix} ${e.label}: ${e.messageCount} tin nhắn${detail}`);
    }

    if (report.entries.length > 20) {
      lines.push(`... và ${report.entries.length - 20} thành viên khác.`);
    }

    return lines.join("\n");
  }
}
