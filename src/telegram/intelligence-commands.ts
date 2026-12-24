import { InlineKeyboard, type Bot, type Context } from "grammy";
import type { ExperienceReflector } from "../ai/experience-reflector.js";
import type { GroupPulseAnalyzer } from "../ai/group-pulse-analyzer.js";
import type { TextEmbedder } from "../ai/local-embedder.js";
import type { MemoryConsolidator } from "../ai/memory-consolidator.js";
import type { ChatTurn } from "../ai/prompt-builder.js";
import type { ContextualQueryRewriter } from "../ai/query-rewriter.js";
import type { CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { AnalyticsEngineDb } from "../storage/analytics-engine-db.js";
import {
  isRankingRestrictedForMembersByRules,
  type ActivityRankingRange,
} from "../storage/group-analytics.js";
import type { DecisionKind, DecisionStatus, GroupMemoryDb } from "../storage/group-memory-db.js";
import type { GroupSyncService } from "../storage/group-sync-service.js";
import type { KnowledgeStore } from "../storage/knowledge-store.js";
import type { LessonQueueStore } from "../storage/lesson-queue.js";

export interface TelegramHistorySyncResult {
  hoursBack: number;
  fetched: number;
  imported: number;
  skipped: number;
  highlights: string[];
}

export interface IntelligenceCommandsDeps {
  memoryDb: GroupMemoryDb;
  store?: KnowledgeStore | undefined;
  lessonQueue?: LessonQueueStore | undefined;
  analyticsDb?: AnalyticsEngineDb | undefined;
  experienceReflector?: ExperienceReflector | undefined;
  syncTelegramHistory?:
    | ((
        chatId: number,
        options?: { hoursBack?: number | undefined; limit?: number | undefined },
      ) => Promise<TelegramHistorySyncResult>)
    | undefined;
  groupSyncService?: GroupSyncService | undefined;
  localEmbedder?: TextEmbedder | undefined;
  queryRewriter?: ContextualQueryRewriter | undefined;
  getRecentTurns?: ((chatId: number) => ChatTurn[]) | undefined;
  groupPulseAnalyzer: GroupPulseAnalyzer;
  memoryConsolidator: MemoryConsolidator;
  audit: AuditLogger;
  resolveRoleOrNotify: (
    ctx: Context,
    requireAdmin: boolean,
    actionName: string,
  ) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string) => Promise<void>;
  getDisplayName: (ctx: Context) => string;
}

function isGroupChatType(chatType: string | undefined): boolean {
  return chatType === "group" || chatType === "supergroup";
}

function formatDecisionList(
  items: ReturnType<GroupMemoryDb["listDecisions"]>,
  statusLabel: string,
  callerIsAdmin: boolean,
): string {
  if (items.length === 0) {
    const emptyHint =
      statusLabel === "open"
        ? "📋 Nhóm hiện chưa có quyết định / kèo / cam kết nào đang mở."
        : `📋 Không có quyết định nào ở trạng thái "${statusLabel}".`;
    return callerIsAdmin
      ? `${emptyHint}\n\n💡 Admin có thể thêm nhanh: /decisions add <nội dung> [| @phụ_trách | hạn]`
      : emptyHint;
  }

  const lines: string[] = [
    `📋 Quyết định & Cam kết của nhóm (${statusLabel} — ${items.length} mục):`,
    "",
  ];
  for (const d of items) {
    const icon = d.status === "open" ? "🟡" : d.status === "done" ? "✅" : "❌";
    const kindLabel =
      d.kind === "commitment" ? "cam kết" : d.kind === "event" ? "kèo/lịch" : "quyết định";
    const due = d.dueHint ? ` | Hạn: ${d.dueHint}` : "";
    lines.push(
      `${icon} [${d.id}] (${kindLabel}) ${d.summary}\n   ↳ Phụ trách: ${d.ownerName}${due} • ${d.createdAt.slice(0, 10)}`,
    );
  }

  lines.push(
    "",
    callerIsAdmin
      ? "🔧 Lệnh quản lý: /decisions all | /decisions add <nội dung> [| @người | hạn] | /decisions done <mã> | /decisions cancel <mã>"
      : "🔎 Xem tất cả (kể cả đã xong): /decisions all",
  );
  return lines.join("\n");
}

/**
 * Registers Group Intelligence v2 commands outside `commands.ts`:
 * - `/grouppulse [refresh]` (Admin/Owner)
 * - `/decisions [all | add ... | done <id> | cancel <id>]` (All read; Admin/Owner write)
 * - `/consolidate` (Owner-only in private DM)
 */
export function registerIntelligenceCommands(
  bot: Bot,
  deps: IntelligenceCommandsDeps,
): void {
  const {
    memoryDb,
    store,
    localEmbedder,
    queryRewriter,
    getRecentTurns,
    groupPulseAnalyzer,
    memoryConsolidator,
    audit,
    resolveRoleOrNotify,
    sendLongReply,
    getDisplayName,
  } = deps;

  bot.command("ragdebug", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/ragdebug");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const rawQuery = (ctx.match ?? "").trim();
    const stats = memoryDb.getRagStats(chatId);

    if (!rawQuery) {
      await sendLongReply(
        ctx,
        [
          `🔬 Trạng thái Hybrid RAG của nhóm này:`,
          `• Vectors đã index: ${stats.totalEmbeddings} (${localEmbedder?.isReady ? `model ${localEmbedder.modelId} sẵn sàng` : "đang chạy BM25 / chờ warmup"})`,
          `• Kho dữ liệu: ${stats.kbCount} KB | ${stats.qaCount} Q&A | ${stats.decisionCount} Decisions mở | ${stats.docChunkCount} Doc/Link chunks | ${stats.imageNoteCount} Image notes`,
          "",
          "🔎 Cách soi kết quả truy xuất: /ragdebug <câu hỏi cần test>",
        ].join("\n"),
      );
      return;
    }

    const started = Date.now();
    const recentTurns = getRecentTurns ? getRecentTurns(chatId) : [];
    const rw = queryRewriter
      ? await queryRewriter.rewriteForSearch(rawQuery, recentTurns)
      : { originalQuery: rawQuery, effectiveQuery: rawQuery, rewritten: false };
    const qVec = localEmbedder ? await localEmbedder.embed(rw.effectiveQuery) : null;
    const hits = memoryDb.searchHybrid(chatId, rw.effectiveQuery, {
      queryVector: qVec,
      model: localEmbedder?.modelId,
      limit: 5,
    });
    const elapsedMs = Date.now() - started;

    await audit.log({
      chatId,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:ragdebug",
      target: rawQuery.slice(0, 80),
      status: "allowed",
      detail: `hits=${hits.length} rewritten=${rw.rewritten} ms=${elapsedMs}`,
    });

    const lines: string[] = [
      `🔬 RAG Debug (${elapsedMs}ms | Vectors: ${stats.totalEmbeddings} | Model: ${localEmbedder?.isReady ? "ON" : "BM25-only"})`,
      `• Câu gốc: "${rawQuery}"`,
      ...(rw.rewritten ? [`• Sau Query Rewrite: "${rw.effectiveQuery}"`] : []),
      "",
    ];

    if (hits.length === 0) {
      lines.push("❌ Không tìm thấy ngữ cảnh khớp trong nhóm này.");
    } else {
      lines.push(`✅ Top ${hits.length} kết quả (Hybrid RRF + Recency):`);
      for (let i = 0; i < hits.length; i += 1) {
        const h = hits[i]!;
        const signals = [
          h.bm25Rank !== undefined ? `BM25=#${h.bm25Rank}` : null,
          h.vectorRank !== undefined ? `Vec=#${h.vectorRank} (cos=${h.cosine ?? "?"})` : null,
        ]
          .filter(Boolean)
          .join(" + ");
        lines.push(
          `${i + 1}. [${h.label} | ${h.timestamp}] RRF=${h.score} (${signals})\n   ${h.text.slice(0, 170)}`,
        );
      }
    }

    await sendLongReply(ctx, lines.join("\n"));
  });

  bot.command("topchat", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/topchat");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const isAdmin = role === "admin" || role === "owner";
    if (!isAdmin && store && isGroupChatType(ctx.chat.type)) {
      const rules = await store.getGroupRules(chatId);
      if (isRankingRestrictedForMembersByRules(rules)) {
        await audit.log({
          chatId,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:topchat",
          status: "denied",
          detail: "Blocked by group RULES.md restriction for members",
        });
        await sendLongReply(
          ctx,
          "⛔ Hiện tại nhóm đang có rule giới hạn chỉ Admin/Owner mới được xem bảng xếp hạng tương tác.",
        );
        return;
      }
    }

    const rawArg = (ctx.match ?? "").trim().toLowerCase();
    let range: ActivityRankingRange = "today";
    if (rawArg === "yesterday" || rawArg === "homqua" || rawArg === "hôm qua") {
      range = "yesterday";
    } else if (rawArg === "7d" || rawArg === "week" || rawArg === "tuan") {
      range = "7d";
    } else if (rawArg === "30d" || rawArg === "month" || rawArg === "thang") {
      range = "30d";
    }

    const report = await groupPulseAnalyzer.analyticsService.computeActivityRanking(chatId, {
      range,
    });
    await audit.log({
      chatId,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:topchat",
      target: `range:${range}`,
      status: "allowed",
      detail: `source=${report.source} total=${report.totalMessages}`,
    });
    await sendLongReply(
      ctx,
      `${groupPulseAnalyzer.analyticsService.formatActivityRanking(report)}\n\n💡 Xem khoảng khác: /topchat today | yesterday | 7d | 30d`,
    );
  });

  bot.command("grouppulse", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/grouppulse");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const rawArg = (ctx.match ?? "").trim().toLowerCase();
    const force = rawArg === "refresh" || rawArg === "force" || rawArg === "new";

    if (force) {
      await sendLongReply(ctx, "⏳ Đang làm mới Group Pulse & Social Graph của nhóm trên luồng phụ...");
    }

    try {
      const result = await groupPulseAnalyzer.analyzeGroupPulse(chatId, { force });
      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:grouppulse",
        target: `group:${chatId}`,
        status: result.error ? "error" : "allowed",
        detail: `force=${force} cached=${result.cached} events=${result.analytics.totalEventsInWindow}`,
      });

      const report = groupPulseAnalyzer.formatGroupPulseReport(result.analytics, result.pulse);
      const footer = result.error
        ? `\n\n⚠️ Lưu ý: Phần tổng hợp AI gặp lỗi (${result.error}), đang hiển thị thống kê SQLite mới nhất.`
        : "\n\n💡 Gõ /grouppulse refresh để ép phân tích AI lại ngay.";
      await sendLongReply(ctx, `${report}${footer}`);
    } catch (err) {
      await sendLongReply(
        ctx,
        `❌ Lỗi chạy /grouppulse: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });

  bot.command("decisions", async (ctx) => {
    const rawArg = (ctx.match ?? "").trim();
    const tokens = rawArg.split(/\s+/).filter(Boolean);
    const sub = (tokens[0] ?? "").toLowerCase();

    const isMutating = sub === "add" || sub === "done" || sub === "cancel";
    const role = await resolveRoleOrNotify(
      ctx,
      isMutating,
      isMutating ? `/decisions ${sub}` : "/decisions",
    );
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const displayName = getDisplayName(ctx);
    const callerIsAdmin = role === "admin" || role === "owner";

    if (!sub || sub === "open" || sub === "all" || sub === "closed") {
      const statusFilter: DecisionStatus | "all" =
        sub === "all" ? "all" : sub === "closed" ? "done" : "open";
      const items = memoryDb.listDecisions(chatId, { status: statusFilter, limit: 30 });
      await sendLongReply(ctx, formatDecisionList(items, statusFilter, callerIsAdmin));
      return;
    }

    if (sub === "add") {
      const rest = rawArg.slice(sub.length).trim();
      if (!rest) {
        await sendLongReply(
          ctx,
          "📌 Cú pháp: /decisions add <nội dung đã chốt> [| @người_phụ_trách | hạn]\nVí dụ: /decisions add Chốt đi ăn lẩu tối thứ 6 | @huynhnv135 | 19:00 T6",
        );
        return;
      }

      const parts = rest.split("|").map((p) => p.trim());
      const summary = parts[0] ?? "";
      const ownerName = parts[1] || displayName;
      const dueHint = parts[2] || undefined;

      // Detect event/commitment hint automatically
      const lowerSummary = summary.toLowerCase();
      const kind: DecisionKind = /(?:hẹn|lịch|ăn|nhậu|cafe|họp|tối|sáng|thứ\s+\d)/i.test(lowerSummary)
        ? "event"
        : /(?:sẽ|hứa|cam kết|nhận làm|phụ trách|gửi|làm xong)/i.test(lowerSummary)
          ? "commitment"
          : "decision";

      const saved = await memoryDb.addDecisions(chatId, [
        {
          kind,
          summary,
          ownerName,
          dueHint,
          confidence: 1.0,
          createdBy: displayName,
        },
      ]);

      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:decisions_add",
        target: saved[0]?.id ?? "duplicate",
        status: "allowed",
        detail: summary.slice(0, 100),
      });

      if (saved.length === 0) {
        await sendLongReply(ctx, "ℹ️ Quyết định/kèo tương tự đã tồn tại trong 7 ngày gần đây rồi.");
      } else {
        const d = saved[0]!;
        await sendLongReply(
          ctx,
          `📌 Đã lưu [${d.id}] (${d.kind}): "${d.summary}"\n• Phụ trách: ${d.ownerName}${d.dueHint ? ` | Hạn: ${d.dueHint}` : ""}`,
        );
      }
      return;
    }

    if (sub === "done" || sub === "cancel") {
      const targetId = tokens[1]?.trim();
      if (!targetId) {
        await sendLongReply(ctx, `⚠️ Cú pháp: /decisions ${sub} <mã_quyết_định> (vd: dec_a1b2c3)`);
        return;
      }
      const nextStatus: DecisionStatus = sub === "done" ? "done" : "cancelled";
      const updated = await memoryDb.updateDecisionStatus(chatId, targetId, nextStatus);

      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: `cmd:decisions_${sub}`,
        target: targetId,
        status: updated ? "allowed" : "error",
      });

      if (!updated) {
        await sendLongReply(ctx, `❌ Không tìm thấy mã quyết định "${targetId}" trong nhóm này.`);
      } else if (updated.status === "done") {
        await sendLongReply(ctx, `✅ Đã đóng hoàn thành [${updated.id}]: "${updated.summary}".`);
      } else {
        await sendLongReply(ctx, `❌ Đã huỷ [${updated.id}]: "${updated.summary}".`);
      }
      return;
    }

    await sendLongReply(
      ctx,
      [
        "📋 Cách dùng lệnh /decisions:",
        "• /decisions — Xem các quyết định/kèo đang mở của nhóm",
        "• /decisions all — Xem tất cả (mở, đã xong, đã huỷ)",
        "• /decisions add <nội dung> [| @phụ_trách | hạn] — [Admin] Ghi nhận mới",
        "• /decisions done <mã> — [Admin] Đánh dấu hoàn thành",
        "• /decisions cancel <mã> — [Admin] Huỷ kèo/quyết định",
      ].join("\n"),
    );
  });

  bot.command("consolidate", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/consolidate");
    if (!role || !ctx.chat || !ctx.from) return;

    if (role !== "owner") {
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:consolidate",
        status: "denied",
        detail: "Non-owner attempted /consolidate",
      });
      await sendLongReply(ctx, "🔒 Lệnh /consolidate chỉ dành riêng cho Owner của bot.");
      return;
    }

    if (isGroupChatType(ctx.chat.type)) {
      await sendLongReply(
        ctx,
        "🔒 Để tránh lộ báo cáo tổng hợp liên nhóm ra chat công khai, vui lòng nhắn /consolidate trực tiếp trong DM riêng với bot.",
      );
      return;
    }

    await sendLongReply(ctx, "⏳ Đang chạy hợp nhất bộ nhớ toàn bộ các nhóm & tổng hợp báo cáo...");

    void (async () => {
      try {
        const report = await memoryConsolidator.runWeeklyConsolidation({
          force: true,
          sendDigest: false,
        });
        await audit.log({
          chatId: ctx.chat!.id,
          userId: ctx.from!.id,
          ...(ctx.from?.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:consolidate",
          status: "allowed",
          detail: `groups=${report.groupsProcessed} skipped=${report.skipped}`,
        });

        if (report.skipped) {
          await sendLongReply(ctx, `ℹ️ Bỏ qua: ${report.reason ?? "Đang bận"}`);
          return;
        }
        await sendLongReply(ctx, report.digestText);
      } catch (err) {
        await sendLongReply(
          ctx,
          `❌ Lỗi chạy /consolidate: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    })();
  });

  // === /lessons (L1 Pending Rule Queue + L2 Autonomous Experience Notes) ===
  if (deps.lessonQueue || deps.analyticsDb) {
    const lessonQueue = deps.lessonQueue;
    const analyticsDb = deps.analyticsDb;

    bot.command("lessons", async (ctx) => {
      if (!ctx.chat || !isGroupChatType(ctx.chat.type)) {
        await sendLongReply(ctx, "Lệnh `/lessons` dùng trong nhóm chat để quản lý bài học rút kinh nghiệm của bot.");
        return;
      }
      const rawArg = (ctx.match ?? "").trim();
      const tokens = rawArg.split(/\s+/).filter(Boolean);
      const sub = (tokens[0] ?? "").toLowerCase();

      // Subcommand: `/lessons learned [domain]` — inspect active L2 autonomous experience notes
      if (sub === "learned" || sub === "active" || sub === "exp") {
        const role = await resolveRoleOrNotify(ctx, false, "/lessons learned");
        if (!role) return;
        if (!analyticsDb) {
          await sendLongReply(ctx, "⚠️ Bộ nhớ kinh nghiệm tự rút ra (v12) chưa được kích hoạt.");
          return;
        }
        const domainFilter = tokens[1]?.trim().toLowerCase() || undefined;
        const notes = analyticsDb.listExperienceNotes(ctx.chat.id, {
          status: "active",
          domain: domainFilter,
          limit: 15,
        });
        if (notes.length === 0) {
          await sendLongReply(
            ctx,
            domainFilter
              ? `🧠 Chưa có kinh nghiệm L2 đang hoạt động cho lĩnh vực "${domainFilter}".`
              : "🧠 Nhóm chưa có kinh nghiệm L2 nào đang hoạt động. Bot sẽ tự rút kinh nghiệm khi có phản hồi sửa sai hoặc chạy `/reflect`.",
          );
          return;
        }
        const lines: string[] = [
          `🧠 Kinh nghiệm bot đã tự rút ra (${notes.length} mục đang áp dụng${domainFilter ? ` — lĩnh vực: ${domainFilter}` : ""}):`,
          "",
        ];
        for (const n of notes) {
          const scopeTag = n.scope === "analytical" ? "📊 Phân tích" : "🗣️ Hành vi";
          lines.push(
            `• [${n.id}] (${scopeTag} | ${n.domain} | +${n.helpedCount}/-${n.regressedCount} | dùng ${n.appliedCount} lần)\n  ↳ ${n.lessonText}`,
          );
        }
        lines.push("", "🔧 Admin có thể vô hiệu hóa bài học lỗi thời: /lessons retire <mã_exp>");
        await sendLongReply(ctx, lines.join("\n"));
        return;
      }

      // Subcommand: `/lessons retire <exp_id>` — Admin retires an L2 experience note
      if (sub === "retire" || sub === "drop" || sub === "delete") {
        const role = await resolveRoleOrNotify(ctx, true, "/lessons retire");
        if (!role || !ctx.from) return;
        if (!analyticsDb) {
          await sendLongReply(ctx, "⚠️ Bộ nhớ kinh nghiệm (v12) chưa sẵn sàng.");
          return;
        }
        const targetId = tokens[1]?.trim();
        if (!targetId) {
          await sendLongReply(ctx, "⚠️ Cú pháp: /lessons retire <mã_kinh_nghiệm> (xem mã bằng `/lessons learned`)");
          return;
        }
        const ok = analyticsDb.retireExperience(ctx.chat.id, targetId);
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "lesson:retire_l2",
          target: targetId,
          status: ok ? "allowed" : "error",
        });
        await sendLongReply(
          ctx,
          ok
            ? `🗑️ Đã vô hiệu hóa (retired) kinh nghiệm [${targetId}]. Bot sẽ không áp dụng bài học này nữa.`
            : `❌ Không tìm thấy kinh nghiệm mã "${targetId}" trong nhóm này.`,
        );
        return;
      }

      // Default / `/lessons pending`: L1 pending queue for Admin/Owner approval into RULES.md
      const role = await resolveRoleOrNotify(ctx, true, "/lessons");
      if (!role) return;

      const pending = lessonQueue ? lessonQueue.listPending(ctx.chat.id, 5) : [];
      const activeL2Count = analyticsDb
        ? analyticsDb.listExperienceNotes(ctx.chat.id, { status: "active", limit: 30 }).length
        : 0;
      if (pending.length === 0) {
        await sendLongReply(
          ctx,
          [
            "📚 Hiện không có bài học L1 nào đang chờ duyệt vào RULES.md.",
            `🧠 Kinh nghiệm L2 tự rút ra đang hoạt động: ${activeL2Count} mục (xem: /lessons learned).`,
            "💡 Dùng /reflect [domain] để chạy hậu kiểm dự báo và tự rút kinh nghiệm mới.",
          ].join("\n"),
        );
        return;
      }

      await sendLongReply(
        ctx,
        `📚 Có ${pending.length} bài học hành vi đang chờ Admin/Owner duyệt (bấm nút bên dưới từng mục | L2 đang chạy: ${activeL2Count} mục — xem /lessons learned):`,
      );
      for (const item of pending) {
        const kb = new InlineKeyboard()
          .text("✅ Lưu vào RULES nhóm", `ls:ok:${item.id}`)
          .text("❌ Bỏ qua", `ls:no:${item.id}`);
        const card = [
          `🎓 Đề xuất bài học [${item.id}]`,
          `• Góp ý từ ${item.triggerSpeaker} (${item.createdAt.slice(0, 10)}): "${item.userFeedback}"`,
          `• Quy tắc đề xuất: ${item.proposedLesson}`,
        ].join("\n");
        await ctx.reply(card, { reply_markup: kb }).catch(() => undefined);
      }
    });

    if (lessonQueue) {
      bot.callbackQuery(/^ls:(ok|no):([a-zA-Z0-9_-]+)$/, async (ctx) => {
        const chat = ctx.chat;
        const from = ctx.from;
        const match = ctx.match;
        if (!chat || !from || !isGroupChatType(chat.type) || !match) {
          await ctx.answerCallbackQuery({ text: "Không hợp lệ.", show_alert: true }).catch(() => undefined);
          return;
        }

        const role = await resolveRoleOrNotify(ctx, true, "lesson:review");
        if (!role) {
          await ctx.answerCallbackQuery({
            text: "⛔ Chỉ Admin nhóm hoặc Chủ bot mới được duyệt bài học!",
            show_alert: true,
          }).catch(() => undefined);
          return;
        }

        const decision = match[1] === "ok" ? "approved" : "rejected";
        const lessonId = match[2]!;
        const reviewer = getDisplayName(ctx);
        const updated = lessonQueue.decide(chat.id, lessonId, decision, reviewer);
        if (!updated) {
          await ctx.answerCallbackQuery({ text: "⏳ Bài học này đã được xử lý trước đó.", show_alert: true }).catch(() => undefined);
          return;
        }

        if (decision === "approved" && deps.store) {
          await deps.store.addGroupRule(chat.id, updated.proposedLesson, reviewer);
        }

        await audit.log({
          chatId: chat.id,
          userId: from.id,
          ...(from.username ? { username: from.username } : {}),
          role,
          action: `lesson:${decision}`,
          target: lessonId,
          status: "allowed",
        });

        await ctx.answerCallbackQuery({
          text: decision === "approved" ? "✅ Đã duyệt & lưu vào RULES nhóm!" : "❌ Đã bỏ qua bài học.",
        }).catch(() => undefined);

        const finalMsg =
          decision === "approved"
            ? `✅ ${reviewer} đã duyệt bài học [${lessonId}] và lưu vào RULES.md của nhóm:\n• ${updated.proposedLesson}`
            : `❌ ${reviewer} đã bỏ qua đề xuất bài học [${lessonId}].`;
        await ctx.editMessageText(finalMsg).catch(() => undefined);
      });
    }
  }

  // === /reflect [domain] — Analytical Post-Mortem & Self-Reflection Trigger (Admin/Owner) ===
  if (deps.experienceReflector && deps.analyticsDb) {
    const reflector = deps.experienceReflector;
    const analyticsDb = deps.analyticsDb;

    bot.command("reflect", async (ctx) => {
      const role = await resolveRoleOrNotify(ctx, true, "/reflect");
      if (!role || !ctx.chat || !ctx.from) return;

      const chatId = ctx.chat.id;
      const requestedDomain = (ctx.match ?? "").trim().toLowerCase();

      if (requestedDomain) {
        const res = await reflector.reflectOnEvaluatedPredictions(chatId, requestedDomain);
        await audit.log({
          chatId,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:reflect",
          target: requestedDomain,
          status: "allowed",
          detail: `evaluated=${res.evaluatedCount} hit=${res.hitCount}`,
        });
        await sendLongReply(ctx, res.summary);
        return;
      }

      // No domain passed: run reflection across every domain that has evaluated predictions, plus show active L2 stats
      const evaluatedAll = analyticsDb.listPredictions(chatId, { status: "evaluated", limit: 60 });
      const domains = Array.from(new Set(evaluatedAll.map((p) => p.domain)));
      const lines: string[] = [];

      if (domains.length > 0) {
        for (const dom of domains.slice(0, 4)) {
          const res = await reflector.reflectOnEvaluatedPredictions(chatId, dom);
          lines.push(res.summary);
        }
      } else {
        const pendingAll = analyticsDb.listPredictions(chatId, { status: "pending", limit: 20 });
        lines.push(
          `🧠 Chưa có dự báo nào đã đối chiếu kết quả để hậu kiểm (hiện có ${pendingAll.length} dự báo đang chờ kết quả thực tế).`,
        );
      }

      const activeNotes = analyticsDb.listExperienceNotes(chatId, { status: "active", limit: 8 });
      lines.push(
        "",
        `📚 Tổng kinh nghiệm L2 đang hoạt động: ${activeNotes.length} mục.`,
        ...activeNotes.slice(0, 5).map(
          (n) => `• [${n.id}] (${n.domain}, +${n.helpedCount}/-${n.regressedCount}): ${n.lessonText}`,
        ),
        "",
        "💡 Xem chi tiết: /lessons learned | Chạy riêng lĩnh vực: /reflect xsmb | /reflect stock_vn",
      );

      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:reflect",
        target: "all",
        status: "allowed",
        detail: `domains=${domains.length} activeExp=${activeNotes.length}`,
      });
      await sendLongReply(ctx, lines.join("\n"));
    });
  }

  // === /sync [hours | days | all | resume | status | reset] — MTProto Read-Only Group History Sync (Admin/Owner) ===
  if (deps.groupSyncService || deps.syncTelegramHistory) {
    const syncService = deps.groupSyncService;
    const syncTelegramHistory = deps.syncTelegramHistory;

    bot.command("sync", async (ctx) => {
      const role = await resolveRoleOrNotify(ctx, true, "/sync");
      if (!role || !ctx.chat || !ctx.from) return;

      if (!isGroupChatType(ctx.chat.type)) {
        await sendLongReply(ctx, "Lệnh /sync chỉ dùng trong nhóm chat để đồng bộ tin nhắn bị hụt qua MTProto.");
        return;
      }

      const rawArg = (ctx.match ?? "").trim();
      const tokens = rawArg.split(/\s+/).filter(Boolean);
      const firstLower = (tokens[0] ?? "").toLowerCase();

      if (syncService && firstLower === "status") {
        const st = await syncService.getSyncState(ctx.chat.id);
        await sendLongReply(
          ctx,
          [
            `📊 Trạng thái đồng bộ lịch sử nhóm (${ctx.chat.id}):`,
            `• Tổng tin đã lưu Transcript: ${st.totalTranscriptSaved}`,
            `• Tổng tin đã nạp SQLite: ${st.totalSqliteImported}`,
            `• Cursor oldest msgId: ${st.oldestSyncedMsgId ?? "(chưa có)"}`,
            `• Đã kéo hết toàn bộ lịch sử: ${st.completedAll ? "✅ Hoàn tất" : "⏳ Chưa hết (dùng /sync all hoặc /sync resume)"}`,
            `• Lần chạy cuối: ${st.lastRunAt || "chưa chạy"}`,
          ].join("\n"),
        );
        return;
      }

      if (syncService && firstLower === "reset") {
        await syncService.resetSyncState(ctx.chat.id);
        await sendLongReply(ctx, "♻️ Đã đặt lại checkpoint `/sync` — lần `/sync all` tới sẽ quét lại từ tin mới nhất.");
        return;
      }

      if (syncService && (firstLower === "all" || firstLower === "full" || firstLower === "resume")) {
        const mode = firstLower === "resume" ? "resume" : "all";
        const numArg = tokens.map((t) => Number(t)).find((n) => Number.isFinite(n) && n >= 10);
        const limit = numArg ? Math.min(10_000, Math.round(numArg)) : 2_000;

        await sendLongReply(
          ctx,
          mode === "resume"
            ? `⏳ Đang đồng bộ tiếp lịch sử nhóm từ checkpoint cũ (tối đa ${limit} tin/đợt)...`
            : `⏳ Đang kéo toàn bộ lịch sử tin nhắn nhóm qua MTProto phân trang (tối đa ${limit} tin/đợt)...`,
        );

        try {
          const res = await syncService.syncGroupHistory(ctx.chat.id, { mode, limit });
          await audit.log({
            chatId: ctx.chat.id,
            userId: ctx.from.id,
            ...(ctx.from.username ? { username: ctx.from.username } : {}),
            role,
            action: `cmd:sync:${mode}`,
            target: `limit:${limit}`,
            status: "allowed",
            detail: `fetched=${res.fetched} txSaved=${res.transcriptSaved} sqlite=${res.imported}`,
          });
          const lines = [
            `📥 Đồng bộ MTProto (${mode.toUpperCase()} — ${res.pagesFetched} trang) hoàn tất:`,
            `• Quét từ Telegram: ${res.fetched} tin`,
            `• Đã ghi mới vào transcript JSONL: ${res.transcriptSaved} tin`,
            `• Đã nạp mới vào SQLite RAG: ${res.imported} tin (bỏ qua trùng/nhiễu: ${res.skipped})`,
          ];
          if (res.hasMore) {
            lines.push(`• Vẫn còn lịch sử cũ hơn (oldest msgId=${res.oldestSyncedMsgId}) — gõ \`/sync resume\` để kéo tiếp.`);
          } else {
            lines.push("• ✅ Đã chạm đầu lịch sử (hoàn tất toàn bộ nhóm).");
          }
          if (res.highlights.length > 0) {
            lines.push("", "📌 Một vài tin vừa đồng bộ:", ...res.highlights.slice(0, 6));
          }
          await sendLongReply(ctx, lines.join("\n"));
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          await audit.log({
            chatId: ctx.chat.id,
            userId: ctx.from.id,
            ...(ctx.from.username ? { username: ctx.from.username } : {}),
            role,
            action: `cmd:sync:${mode}`,
            target: `limit:${limit}`,
            status: "error",
            detail: msg,
          });
          await sendLongReply(ctx, `❌ Không thể đồng bộ lịch sử Telegram: ${msg}`);
        }
        return;
      }

      // Legacy /sync [hours|Nd] mode
      const daysMatch = firstLower.match(/^(\d+)d$/i);
      const parsedHours = daysMatch
        ? Number(daysMatch[1]) * 24
        : rawArg
          ? Number(rawArg.replace(/h$/i, ""))
          : 48;
      const maxH = syncService ? 8760 : 168;
      const hoursBack =
        Number.isFinite(parsedHours) && parsedHours >= 1
          ? Math.min(maxH, Math.round(parsedHours))
          : 48;

      await sendLongReply(
        ctx,
        `⏳ Đang kéo lại lịch sử tin nhắn nhóm ${hoursBack} giờ gần nhất qua MTProto Read-Only...`,
      );

      try {
        const res = syncService
          ? await syncService.syncGroupHistory(ctx.chat.id, {
              mode: "recent",
              hoursBack,
              limit: hoursBack > 48 ? 1_000 : 200,
            })
          : await syncTelegramHistory!(ctx.chat.id, { hoursBack, limit: 150 });
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:sync",
          target: `${hoursBack}h`,
          status: "allowed",
          detail: `fetched=${res.fetched} imported=${res.imported} skipped=${res.skipped}`,
        });
        const txNote =
          "transcriptSaved" in res
            ? `• Đã ghi mới vào transcript JSONL: ${res.transcriptSaved} tin\n`
            : "";
        const lines = [
          `📥 Đồng bộ MTProto (${hoursBack}h gần nhất) hoàn tất:`,
          `• Quét từ Telegram: ${res.fetched} tin`,
          `${txNote}• Đã nạp mới vào SQLite & trí nhớ nhóm: ${res.imported} tin`,
          `• Bỏ qua (đã có sẵn hoặc tin nhiễu/rất ngắn): ${res.skipped} tin`,
          "",
          "💡 Kéo toàn bộ lịch sử: `/sync all` | Xem tiến độ: `/sync status` | Kéo tiếp: `/sync resume`",
        ];
        if (res.highlights.length > 0) {
          lines.push("", "📌 Một vài tin vừa đồng bộ:", ...res.highlights.slice(0, 6));
        }
        await sendLongReply(ctx, lines.join("\n"));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:sync",
          target: `${hoursBack}h`,
          status: "error",
          detail: msg,
        });
        await sendLongReply(ctx, `❌ Không thể đồng bộ lịch sử Telegram: ${msg}`);
      }
    });
  }

  // === /strategy [domain] — Champion / Challenger Strategy Governance (Admin/Owner approval) ===
  if (deps.analyticsDb) {
    const analyticsDb = deps.analyticsDb;

    bot.command("strategy", async (ctx) => {
      const role = await resolveRoleOrNotify(ctx, true, "/strategy");
      if (!role || !ctx.chat || !ctx.from) return;

      const domain = (ctx.match ?? "").trim().toLowerCase() || undefined;
      const strategies = analyticsDb.listStrategies(ctx.chat.id, domain);
      if (strategies.length === 0) {
        await sendLongReply(
          ctx,
          domain
            ? `🧪 Chưa có chiến lược phân tích nào cho lĩnh vực "${domain}". Hãy nhờ bot thử nghiệm (vd: "cải thiện thuật toán phân tích ${domain}") để tạo Challenger kèm Walk-Forward Backtest.`
            : '🧪 Nhóm chưa có chiến lược phân tích nào. Hãy nhờ bot tạo & backtest (vd: "cải thiện thuật toán phân tích xsmb" hoặc "tạo chiến lược phân tích FPT").',
        );
        return;
      }

      await sendLongReply(
        ctx,
        `🧪 Danh sách chiến lược phân tích (${strategies.length} bản${domain ? ` — lĩnh vực: ${domain}` : ""}):`,
      );

      for (const s of strategies.slice(0, 6)) {
        const roleIcon = s.role === "champion" ? "🏆 CHAMPION" : s.role === "challenger" ? "🧪 CHALLENGER" : "🗄️ RETIRED";
        const btSummary =
          typeof s.backtest?.summary === "string"
            ? s.backtest.summary
            : "Chưa có dữ liệu backtest.";
        const card = [
          `${roleIcon} [${s.id}] ${s.domain} — "${s.name}" v${s.version}`,
          `• Tạo bởi: ${s.createdBy} (${s.createdAt.slice(0, 10)})`,
          `• Backtest: ${btSummary}`,
        ].join("\n");

        if (s.role === "challenger") {
          const kb = new InlineKeyboard()
            .text("🏆 Thăng hạng Champion", `st:pro:${s.id}`)
            .text("🗑️ Loại bỏ", `st:ret:${s.id}`);
          await ctx.reply(card, { reply_markup: kb }).catch(() => undefined);
        } else {
          await ctx.reply(card).catch(() => undefined);
        }
      }
    });

    bot.callbackQuery(/^st:(pro|ret):([a-zA-Z0-9_-]+)$/, async (ctx) => {
      const chat = ctx.chat;
      const from = ctx.from;
      const match = ctx.match;
      if (!chat || !from || !match) {
        await ctx.answerCallbackQuery({ text: "Không hợp lệ.", show_alert: true }).catch(() => undefined);
        return;
      }
      const role = await resolveRoleOrNotify(ctx, true, "strategy:review");
      if (!role) {
        await ctx.answerCallbackQuery({
          text: "⛔ Chỉ Admin nhóm hoặc Chủ bot mới được duyệt chiến lược!",
          show_alert: true,
        }).catch(() => undefined);
        return;
      }

      const op = match[1]!;
      const stratId = match[2]!;
      const reviewer = getDisplayName(ctx);

      if (op === "pro") {
        const promoted = analyticsDb.promoteStrategyToChampion(chat.id, stratId);
        if (!promoted) {
          await ctx.answerCallbackQuery({ text: "Không tìm thấy chiến lược.", show_alert: true }).catch(() => undefined);
          return;
        }
        await audit.log({
          chatId: chat.id,
          userId: from.id,
          ...(from.username ? { username: from.username } : {}),
          role,
          action: "strategy:promote_champion",
          target: stratId,
          status: "allowed",
        });
        await ctx.answerCallbackQuery({ text: "🏆 Đã thăng hạng Champion!" }).catch(() => undefined);
        await ctx
          .editMessageText(
            `🏆 ${reviewer} đã thăng hạng [${promoted.id}] "${promoted.name}" v${promoted.version} thành CHAMPION chính thức cho lĩnh vực ${promoted.domain}!`,
          )
          .catch(() => undefined);
        return;
      }

      const ok = analyticsDb.retireStrategy(chat.id, stratId);
      await audit.log({
        chatId: chat.id,
        userId: from.id,
        ...(from.username ? { username: from.username } : {}),
        role,
        action: "strategy:retire",
        target: stratId,
        status: ok ? "allowed" : "error",
      });
      await ctx.answerCallbackQuery({ text: ok ? "🗑️ Đã loại bỏ Challenger." : "Không tìm thấy." }).catch(() => undefined);
      if (ok) {
        await ctx.editMessageText(`🗑️ ${reviewer} đã loại bỏ chiến lược [${stratId}].`).catch(() => undefined);
      }
    });
  }
}
