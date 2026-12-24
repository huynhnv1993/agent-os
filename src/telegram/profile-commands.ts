import { InputFile, type Bot, type Context } from "grammy";
import type { MemberProfiler } from "../ai/member-profiler.js";
import type { CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type {
  DatasetExporter,
  ExportFormat,
  ExportScope,
} from "../storage/dataset-exporter.js";
import {
  normalizeVietnameseSearchText,
  type GroupMemoryDb,
} from "../storage/group-memory-db.js";
import type { MemberRosterStore } from "../storage/member-roster.js";

export interface ProfileCommandsDeps {
  memoryDb: GroupMemoryDb;
  memberProfiler: MemberProfiler;
  datasetExporter: DatasetExporter;
  memberRoster: MemberRosterStore;
  sandbox: SandboxFs;
  audit: AuditLogger;
  resolveRoleOrNotify: (
    ctx: Context,
    requireAdmin: boolean,
    actionName: string,
  ) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string) => Promise<void>;
  getDisplayName: (ctx: Context) => string;
}

const VALID_SCOPES = new Set<ExportScope>(["qa", "kb", "profiles", "decisions", "all"]);
const VALID_FORMATS = new Set<ExportFormat>(["jsonl", "md", "csv"]);
const MAX_TELEGRAM_UPLOAD_BYTES = 4 * 1024 * 1024; // 4 MB safety cap

function formatMyProfileReply(
  displayName: string,
  stored: ReturnType<GroupMemoryDb["getMemberInsight"]>,
  stats: ReturnType<GroupMemoryDb["getMemberStats"]>,
): string {
  const lines: string[] = [
    `🧠 Hồ sơ tương tác của ${displayName} (chỉ trong nhóm/chat này):`,
    `- Trạng thái phân tích: ${stored.optOut ? "🚫 Đã tắt (opt-out)" : "✅ Đang bật"}`,
    `- Thống kê đã lưu: ${stats.totalQa} lượt Hỏi-Đáp | ${stats.totalSignals} tin nhắn tín hiệu | ${stats.newSinceWatermark} mục mới chờ phân tích`,
  ];

  if (stats.topTools.length > 0) {
    lines.push(`- Công cụ hay dùng: ${stats.topTools.join(", ")}`);
  }

  if (stored.profile) {
    const p = stored.profile;
    lines.push(
      "",
      `🎭 Phong cách giao tiếp: ${p.communicationStyle.tone}`,
      `📏 Độ dài ưa thích: ${p.communicationStyle.preferredLength}`,
      `💬 Xưng hô: ${p.communicationStyle.addressing}`,
    );
    if (p.communicationStyle.habits.length > 0) {
      lines.push(`✨ Thói quen: ${p.communicationStyle.habits.join("; ")}`);
    }
    if (p.interests.length > 0) {
      lines.push(`📌 Chủ đề quan tâm: ${p.interests.join(", ")}`);
    }
    if (p.behavioralProfile) {
      const bp = p.behavioralProfile;
      if (bp.personalityTraits.length > 0) {
        lines.push(`🧭 Nét tính cách / xu hướng: ${bp.personalityTraits.join("; ")}`);
      }
      if (bp.desiresAndGoals.length > 0) {
        lines.push(`🎯 Mong muốn / mục tiêu: ${bp.desiresAndGoals.join("; ")}`);
      }
      if (bp.strengths.length > 0) {
        lines.push(`💪 Điểm mạnh: ${bp.strengths.join("; ")}`);
      }
      if (bp.watchouts.length > 0) {
        lines.push(`⚠️ Điểm cần lưu ý: ${bp.watchouts.join("; ")}`);
      }
    }

    const activeFacts = p.temporalFacts.filter((f) => f.status === "active").slice(-5);
    if (activeFacts.length > 0) {
      lines.push("", "📝 Ghi nhận gần đây:");
      for (const f of activeFacts) {
        lines.push(`- ${f.fact} (${f.validFrom}, tin cậy ${Math.round(f.confidence * 100)}%)`);
      }
    }

    if (p.qaHighlights.length > 0) {
      lines.push("", "💡 Điểm nhấn Hỏi-Đáp:");
      for (const h of p.qaHighlights.slice(-4)) {
        lines.push(`- [${h.topic}] ${h.insight}`);
      }
    }

    if (stored.lastAnalyzedAt) {
      lines.push("", `🕒 Cập nhật lần cuối: ${stored.lastAnalyzedAt.replace("T", " ").slice(0, 16)} UTC`);
    }
  } else {
    lines.push(
      "",
      "ℹ️ Chưa có bản phân tích phong cách nào (tự động chạy khi đủ ≥10 tương tác mới, hoặc Admin gõ /analyze).",
    );
  }

  lines.push(
    "",
    "🔧 Tuỳ chọn riêng tư:",
    "- /myprofile optout — Tắt lưu & phân tích dữ liệu của bạn ở nhóm này",
    "- /myprofile optin — Bật lại phân tích dữ liệu",
    "- /myprofile clear confirm — Xoá hồ sơ phân tích hiện tại của bạn",
  );

  return lines.join("\n");
}

/**
 * Registers `/myprofile`, `/analyze`, and `/exportdata` cleanly outside `commands.ts`.
 */
export function registerProfileCommands(bot: Bot, deps: ProfileCommandsDeps): void {
  const {
    memoryDb,
    memberProfiler,
    datasetExporter,
    memberRoster,
    sandbox,
    audit,
    resolveRoleOrNotify,
    sendLongReply,
    getDisplayName,
  } = deps;

  bot.command("myprofile", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/myprofile");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const userId = ctx.from.id;
    const displayName = getDisplayName(ctx);
    const arg = (ctx.match ?? "").trim().toLowerCase();

    if (arg === "optout" || arg === "off") {
      await memoryDb.setMemberOptOut(chatId, userId, displayName, true);
      await audit.log({
        userId,
        chatId,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:myprofile_optout",
        status: "allowed",
      });
      await sendLongReply(
        ctx,
        `✅ Đã tắt thu thập & phân tích hồ sơ của ${displayName} trong nhóm này.\nBạn có thể bật lại bất cứ lúc nào bằng /myprofile optin hoặc xoá hồ sơ cũ bằng /myprofile clear confirm.`,
      );
      return;
    }

    if (arg === "optin" || arg === "on") {
      await memoryDb.setMemberOptOut(chatId, userId, displayName, false);
      await audit.log({
        userId,
        chatId,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:myprofile_optin",
        status: "allowed",
      });
      await sendLongReply(
        ctx,
        `✅ Đã bật lại phân tích hồ sơ & ngữ cảnh cá nhân hoá cho ${displayName} trong nhóm này.`,
      );
      return;
    }

    if (arg === "clear") {
      await sendLongReply(
        ctx,
        "⚠️ Để xác nhận xoá hồ sơ phân tích của bạn trong nhóm này, hãy gõ:\n/myprofile clear confirm",
      );
      return;
    }

    if (arg === "clear confirm") {
      await memoryDb.clearMemberInsight(chatId, userId);
      await audit.log({
        userId,
        chatId,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:myprofile_clear",
        status: "allowed",
      });
      await sendLongReply(
        ctx,
        `🧹 Đã xoá sạch hồ sơ phân tích (INSIGHTS) của ${displayName} trong nhóm này.`,
      );
      return;
    }

    const stored = memoryDb.getMemberInsight(chatId, userId);
    const stats = memoryDb.getMemberStats(chatId, userId);
    await sendLongReply(ctx, formatMyProfileReply(displayName, stored, stats));
  });

  bot.command("profile", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/profile");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const rawArg = (ctx.match ?? "").trim();

    let targetUserId: number | undefined;
    let targetLabel: string | undefined;

    if (rawArg) {
      const cleanToken = normalizeVietnameseSearchText(rawArg.replace(/^@/, ""));
      const members = await memberRoster.getMembers(chatId);
      const speakers = memoryDb.listRecordedSpeakers(chatId);
      const candidates: Array<{ userId: number; username?: string | undefined; displayName: string }> = [
        ...members.map((m) => ({ userId: m.userId, username: m.username, displayName: m.displayName })),
      ];
      const seen = new Set(candidates.map((c) => c.userId));
      for (const s of speakers) {
        if (!seen.has(s.userId)) {
          candidates.push({
            userId: s.userId,
            username: s.speaker.startsWith("@") ? s.speaker.slice(1) : undefined,
            displayName: s.speaker,
          });
        }
      }

      const matched =
        (/^\d+$/.test(cleanToken)
          ? candidates.find((c) => c.userId === Number(cleanToken))
          : undefined) ??
        candidates.find(
          (c) =>
            (c.username && normalizeVietnameseSearchText(c.username) === cleanToken) ||
            normalizeVietnameseSearchText(c.displayName) === cleanToken,
        ) ??
        candidates.find(
          (c) =>
            (c.username && normalizeVietnameseSearchText(c.username).includes(cleanToken)) ||
            normalizeVietnameseSearchText(c.displayName).includes(cleanToken),
        );

      if (matched) {
        targetUserId = matched.userId;
        targetLabel = matched.username ? `${matched.displayName} (@${matched.username})` : matched.displayName;
      } else {
        await sendLongReply(
          ctx,
          `❌ Không tìm thấy thành viên khớp "${rawArg}" trong dữ liệu nhóm này.`,
        );
        return;
      }
    } else if (ctx.msg?.reply_to_message?.from && !ctx.msg.reply_to_message.from.is_bot) {
      const t = ctx.msg.reply_to_message.from;
      targetUserId = t.id;
      targetLabel = t.username
        ? `@${t.username}`
        : [t.first_name, t.last_name].filter(Boolean).join(" ") || String(t.id);
    } else {
      await sendLongReply(
        ctx,
        "🔎 Cách dùng: /profile @username (hoặc reply tin nhắn thành viên rồi gõ /profile).\nBạn cũng có thể hỏi trực tiếp bot: \"Cục Súc phân tích/miêu tả ông @username giúp anh\".",
      );
      return;
    }

    const stored = memoryDb.getMemberInsight(chatId, targetUserId);
    if (stored.optOut) {
      await sendLongReply(ctx, `🚫 ${targetLabel} đã bật opt-out (/myprofile optout), không thể xem hồ sơ.`);
      return;
    }

    const stats = memoryDb.getMemberStats(chatId, targetUserId);
    const recent = memoryDb.getRecentMemberInteractions(chatId, targetUserId, 5);
    await audit.log({
      chatId,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:profile",
      target: String(targetUserId),
      status: "allowed",
    });

    const body = [
      formatMyProfileReply(targetLabel, stored, stats).split("\n\n🔧 Tuỳ chọn riêng tư:")[0]!,
      ...(recent.length > 0
        ? [
            "",
            `🗂️ ${recent.length} mẫu phát ngôn/Q&A gần nhất:`,
            ...recent.map((r) => `- [${r.createdAt.slice(0, 10)}] ${r.question.slice(0, 140)}`),
          ]
        : []),
      "",
      `💡 Gợi ý: Gõ /analyze ${rawArg || targetUserId} để cập nhật hồ sơ mới nhất, hoặc nhắn tự nhiên "Bé Bự phân tích chi tiết ${targetLabel}" để AI tổng hợp sâu.`,
    ].join("\n");

    await sendLongReply(ctx, body);
  });

  bot.command("analyze", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/analyze");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const rawArg = (ctx.match ?? "").trim();

    // Resolve single target if @username, numeric id, or reply-to message was supplied
    let targetUserId: number | undefined;
    let targetDisplayName: string | undefined;

    if (rawArg) {
      const cleanToken = rawArg.replace(/^@/, "").toLowerCase();
      const members = await memberRoster.getMembers(chatId);
      const matched = members.find(
        (m) =>
          m.username?.toLowerCase() === cleanToken ||
          String(m.userId) === cleanToken ||
          m.displayName.toLowerCase() === cleanToken,
      );
      if (matched) {
        targetUserId = matched.userId;
        targetDisplayName = matched.username ? `@${matched.username}` : matched.displayName;
      } else if (/^\d+$/.test(cleanToken)) {
        targetUserId = Number(cleanToken);
        targetDisplayName = cleanToken;
      } else {
        await sendLongReply(
          ctx,
          `❌ Không tìm thấy thành viên "${rawArg}" trong danh sách nhóm này. Thử gõ /analyze (không tham số) để phân tích tất cả thành viên có dữ liệu mới.`,
        );
        return;
      }
    } else if (ctx.msg?.reply_to_message?.from && !ctx.msg.reply_to_message.from.is_bot) {
      const target = ctx.msg.reply_to_message.from;
      targetUserId = target.id;
      targetDisplayName = target.username
        ? `@${target.username}`
        : [target.first_name, target.last_name].filter(Boolean).join(" ") || String(target.id);
    }

    await sendLongReply(
      ctx,
      targetUserId !== undefined
        ? `⏳ Đang chạy phân tích hồ sơ & chưng cất tri thức cho ${targetDisplayName} trên luồng nền...`
        : "⏳ Đang chạy phân tích hồ sơ & chưng cất tri thức cho các thành viên có dữ liệu mới trong nhóm...",
    );

    const run = async (): Promise<void> => {
      if (targetUserId !== undefined) {
        const res = await memberProfiler.analyzeMember(
          chatId,
          targetUserId,
          targetDisplayName ?? String(targetUserId),
          true,
        );
        await audit.log({
          userId: ctx.from!.id,
          chatId,
          ...(ctx.from?.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:analyze_member",
          target: String(targetUserId),
          status: res.status === "error" ? "error" : "allowed",
          detail: `${res.status} (analyzed=${res.analyzedCount}, kb=${res.distilledCount})`,
        });

        if (res.status === "updated") {
          await sendLongReply(
            ctx,
            `✅ Đã cập nhật hồ sơ cho ${res.displayName}:\n- Đã phân tích mới: ${res.analyzedCount} tương tác\n- Đã chưng cất: ${res.distilledCount} mục tri thức (KB)\n- Phong cách: ${res.profile?.communicationStyle.tone ?? "N/A"} | Quan tâm: ${(res.profile?.interests ?? []).slice(0, 5).join(", ") || "Chưa rõ"}`,
          );
        } else if (res.status === "nothing_new") {
          await sendLongReply(ctx, `ℹ️ ${res.displayName} không có tương tác mới nào kể từ lần phân tích trước.`);
        } else if (res.status === "opted_out") {
          await sendLongReply(ctx, `🚫 ${res.displayName} đã bật opt-out nên bot không phân tích hồ sơ.`);
        } else if (res.status === "busy") {
          await sendLongReply(ctx, `⏳ Hồ sơ của ${res.displayName} đang được phân tích ở luồng khác.`);
        } else {
          await sendLongReply(ctx, `❌ Lỗi phân tích ${res.displayName}: ${res.error ?? "Không rõ nguyên nhân"}`);
        }
        return;
      }

      const members = await memberRoster.getMembers(chatId);
      const nameById = new Map(
        members.map((m) => [m.userId, m.username ? `@${m.username}` : m.displayName]),
      );
      const results = await memberProfiler.analyzeGroup(chatId, (uid) => nameById.get(uid));

      await audit.log({
        userId: ctx.from!.id,
        chatId,
        ...(ctx.from?.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:analyze_group",
        status: "allowed",
        detail: `processed=${results.length}`,
      });

      if (results.length === 0) {
        await sendLongReply(ctx, "ℹ️ Hiện chưa có thành viên nào có tương tác mới cần phân tích trong nhóm này.");
        return;
      }

      const updated = results.filter((r) => r.status === "updated");
      const failed = results.filter((r) => r.status === "error");
      const totalAnalyzed = updated.reduce((acc, r) => acc + r.analyzedCount, 0);
      const totalKb = updated.reduce((acc, r) => acc + r.distilledCount, 0);

      const lines = [
        `✅ Hoàn tất phân tích nhóm (${updated.length}/${results.length} thành viên được cập nhật):`,
        `- Tổng tương tác mới đã xử lý: ${totalAnalyzed}`,
        `- Tri thức mới chưng cất vào KB: ${totalKb}`,
      ];
      for (const r of updated.slice(0, 10)) {
        lines.push(`  • ${r.displayName}: +${r.analyzedCount} tương tác, +${r.distilledCount} KB`);
      }
      if (failed.length > 0) {
        lines.push(`⚠️ Lỗi (${failed.length}): ${failed.map((f) => `${f.displayName} (${f.error})`).join("; ")}`);
      }
      await sendLongReply(ctx, lines.join("\n"));
    };

    void run().catch((err) => {
      void sendLongReply(
        ctx,
        `❌ Lỗi chạy /analyze: ${err instanceof Error ? err.message : String(err)}`,
      ).catch(() => undefined);
    });
  });

  bot.command("exportdata", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/exportdata");
    if (!role || !ctx.chat || !ctx.from) return;

    const tokens = (ctx.match ?? "")
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    const scopeRaw = (tokens[0] ?? "all") as ExportScope;
    const formatRaw = (tokens[1] ?? "jsonl") as ExportFormat;

    if (!VALID_SCOPES.has(scopeRaw) || !VALID_FORMATS.has(formatRaw)) {
      await sendLongReply(
        ctx,
        [
          "📦 Cú pháp xuất dataset nhóm này:",
          "/exportdata [qa|kb|profiles|decisions|all] [jsonl|md|csv]",
          "",
          "Ví dụ:",
          "- /exportdata qa jsonl (dữ liệu Hỏi-Đáp chuẩn RAG/fine-tune)",
          "- /exportdata kb md (báo cáo Kho Tri Thức đọc nhanh)",
          "- /exportdata profiles csv (mở Excel kiểm tra phong cách thành viên)",
          "- /exportdata all jsonl (toàn bộ dữ liệu nhóm)",
        ].join("\n"),
      );
      return;
    }

    try {
      const result = await datasetExporter.exportDataset(ctx.chat.id, scopeRaw, formatRaw);
      await audit.log({
        userId: ctx.from.id,
        chatId: ctx.chat.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:export_dataset",
        target: result.relativePath,
        status: "allowed",
        detail: `scope=${result.scope} format=${result.format} records=${result.recordCount} bytes=${result.bytes}`,
      });

      const kbSize = (result.bytes / 1024).toFixed(1);
      const summary = [
        `📦 Đã xuất dataset nhóm này thành công!`,
        `- Phạm vi: ${result.scope} | Định dạng: ${result.format}`,
        `- Số bản ghi: ${result.recordCount} | Dung lượng: ${kbSize} KB`,
      ].join("\n");

      await sendLongReply(ctx, summary);

      if (result.bytes > 0 && result.bytes <= MAX_TELEGRAM_UPLOAD_BYTES) {
        const absPath = await sandbox.resolveSafePath(result.relativePath);
        await ctx.replyWithDocument(new InputFile(absPath), {
          caption: `Dataset ${result.scope}.${result.format} (${result.recordCount} bản ghi)`,
        });
      }
    } catch (err) {
      await sendLongReply(
        ctx,
        `❌ Lỗi xuất dataset: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  });
}
