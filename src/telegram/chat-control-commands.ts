import type { Bot, Context } from "grammy";
import type { CliModelProvider } from "../ai/cli-provider.js";
import type { PollinationsImageGenerator } from "../ai/image-generator.js";
import type { VoiceTranscriber } from "../ai/local-transcriber.js";
import type { ChatTurn } from "../ai/prompt-builder.js";
import type { GroupThreadTracker } from "../ai/thread-tracker.js";
import type { AppConfig } from "../config/env.js";
import type { AdminGuard, CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { GroupMemoryObserver } from "../storage/group-observer.js";
import {
  describeJobSchedule,
  type JobRepeatKind,
  type JobScheduler,
  type ScheduledJob,
} from "../storage/job-scheduler.js";
import {
  computeMuteUntilMs,
  VALID_GROUP_CHAT_MODES,
  VALID_VOICE_ECHO_MODES,
  type GroupChatMode,
  type KnowledgeStore,
  type VoiceEchoMode,
} from "../storage/knowledge-store.js";
import type { MemberRosterStore } from "../storage/member-roster.js";
import type { HandleAiQueryFn } from "./ai-query-pipeline.js";
import {
  CHAT_MODE_PROFILES,
  describeChatMode,
  type EngagementEngine,
} from "./engagement-engine.js";
import type { MediaLibraryStore } from "./media-library.js";

export interface ChatControlCommandsDeps {
  config: AppConfig;
  sandbox: SandboxFs;
  adminGuard: AdminGuard;
  audit: AuditLogger;
  store: KnowledgeStore;
  observer: GroupMemoryObserver;
  memberRoster: MemberRosterStore;
  jobScheduler: JobScheduler;
  aiProvider: CliModelProvider;
  imageGenerator: PollinationsImageGenerator;
  mediaLibrary: MediaLibraryStore;
  engagementEngine: EngagementEngine;
  localTranscriber?: VoiceTranscriber | undefined;
  chatHistories: Map<number, ChatTurn[]>;
  threadTracker: GroupThreadTracker;
  isGroupChat: (chatType: string | undefined) => boolean;
  isAdminOrOwner: (role: CallerRole) => boolean;
  getDisplayName: (ctx: Context) => string;
  buildConversationTitle: (
    botName: string,
    chatType: string,
    chatTitle: string | undefined,
    callerName: string,
  ) => string;
  resolveRoleOrNotify: (ctx: Context, requireAdmin: boolean, actionName: string) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string, opts?: { allowLocalPaths?: boolean }) => Promise<number | undefined>;
  handleAiQuery: HandleAiQueryFn;
}

export function registerChatControlCommands(bot: Bot, deps: ChatControlCommandsDeps): void {
  const {
    config,
    sandbox,
    adminGuard,
    audit,
    store,
    observer,
    memberRoster,
    jobScheduler,
    aiProvider,
    imageGenerator,
    mediaLibrary,
    engagementEngine,
    chatHistories,
    threadTracker,
    isGroupChat,
    isAdminOrOwner,
    getDisplayName,
    buildConversationTitle,
    resolveRoleOrNotify,
    sendLongReply,
    handleAiQuery,
  } = deps;

  // === /status ===
  bot.command("status", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/status");
    if (!role || !ctx.chat) return;

    const inGroup = isGroupChat(ctx.chat.type);
    let botAdminLine = "Không áp dụng (DM)";
    if (inGroup) {
      const check = await adminGuard.verifyBotCanPublish(ctx.api, ctx.chat.id, ctx.me.id, "photo");
      botAdminLine = check.allowed
        ? "✅ Có quyền Admin (được đăng ảnh/video/file/link)"
        : `❌ Chưa đủ quyền (${check.reason})`;
    }

    const chatTitle = "title" in ctx.chat ? ctx.chat.title : undefined;
    const expectedConvTitle = buildConversationTitle(
      config.botWakeName,
      ctx.chat.type,
      chatTitle,
      getDisplayName(ctx),
    );
    const activeConvId = aiProvider.getActiveConversationId(`chat:${ctx.chat.id}`);
    const [groupAliases, chatMode, expressEnabled, mediaStats, groupJobs, groupMembers, groupMute] = inGroup
      ? await Promise.all([
          store.getGroupAliases(ctx.chat.id),
          store.getGroupChatMode(ctx.chat.id),
          store.isGroupExpressEnabled(ctx.chat.id),
          mediaLibrary.getStats(ctx.chat.id),
          jobScheduler.listJobs(ctx.chat.id),
          memberRoster.getMembers(ctx.chat.id),
          store.getGroupMuteState(ctx.chat.id),
        ])
      : ([[], "followup" as GroupChatMode, true, await mediaLibrary.getStats(ctx.chat.id), [] as ScheduledJob[], [], null] as const);

    const lines = [
      `🤖 Bot: ${config.botWakeName} (@${ctx.me.username})`,
      ...(groupAliases.length > 0 ? [`🏷️ Biệt danh chung nhóm: ${groupAliases.join(", ")}`] : []),
      ...(groupMute ? [`🔇 Chế độ im lặng: ĐANG BẬT đến ${groupMute.untilLabel} (bởi ${groupMute.mutedBy})`] : []),
      ...(inGroup
        ? [
            `🎭 Chế độ nói chuyện (/chatmode): ${describeChatMode(chatMode)}`,
            `😎 Biểu cảm & tự thả icon (/express): ${expressEnabled ? `BẬT (cooldown ${Math.round(config.expressReactionCooldownMs / 1000)}s)` : "TẮT"}`,
            `⏰ Lịch tự động (/jobs): ${groupJobs.filter((j) => j.enabled).length} đang bật / ${groupJobs.length} tổng`,
            `👥 Thành viên đã ghi nhận (/members): ${groupMembers.length}`,
          ]
        : []),
      `🎞️ Kho biểu cảm: ${mediaStats.stickers} sticker, ${mediaStats.gifs} GIF, ${mediaStats.memes} meme (${mediaStats.packs.length} bộ sticker)`,
      `👤 Quyền của bạn: ${role.toUpperCase()}`,
      `🛡️ Quyền bot trong nhóm: ${botAdminLine}`,
      `👂 Tự lắng nghe & tóm tắt nhóm: ${config.autoSummaryEnabled ? `BẬT (đang đệm ${observer.getBufferedCount(ctx.chat.id)}/${config.autoSummaryMinMessages} tin)` : "TẮT"}`,
    ];

    if (isAdminOrOwner(role)) {
      lines.push(`🆔 Chat ID: ${ctx.chat.id}`);
    }

    if (role === "owner") {
      const primary = aiProvider.primaryModel;
      lines.push(
        primary ? `🧠 AI chính: ${primary.provider} (${primary.model || "mặc định"})` : "🧠 AI tạm dừng. Kiểm tra cấu hình trong trang quản trị.",
        `🎨 Tạo ảnh AI: ${imageGenerator.providerName} (${imageGenerator.modelName})`,
        `💬 Conversation: ${expectedConvTitle}${activeConvId ? ` (id: ${activeConvId.slice(0, 8)}…)` : " (chưa tạo)"}`,
        `👁️ MTProto Observer: ${config.mtprotoEnabled ? `BẬT (${config.botObserverMode})` : "TẮT"}`,
      );
      if (!inGroup) {
        lines.push(`📁 Sandbox Root: ${sandbox.rootDir}`);
        if (aiProvider.providerName === "agy" && activeConvId) {
          lines.push(`🖥️ Mở conversation ở terminal: agy -r ${activeConvId}`);
        }
      }
    }

    await sendLongReply(ctx, lines.join("\n"), { allowLocalPaths: role === "owner" && !inGroup });
  });

  // === /mute & /unmute — Deterministic Group Silence Controls (Admin/Owner Only) ===
  bot.command("mute", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/mute");
    if (!role || !ctx.chat || !ctx.from) return;
    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /mute chỉ dùng trong nhóm chat.");
      return;
    }

    const raw = (ctx.match ?? "").trim().toLowerCase();
    let durationMinutes: number | undefined;
    let untilTimeVn: string | undefined;

    if (raw && raw !== "forever" && raw !== "on") {
      const durMatch = raw.match(/^(\d+)\s*(m|p|phut|phút|h|g|gio|giờ)$/i);
      if (durMatch) {
        const val = Number(durMatch[1]);
        const unit = durMatch[2]!.toLowerCase();
        durationMinutes = unit.startsWith("h") || unit.startsWith("g") ? val * 60 : val;
      } else if (/^\d{1,2}(?:[:h]\d{1,2})?$/.test(raw)) {
        untilTimeVn = raw;
      } else {
        await sendLongReply(
          ctx,
          "Cách dùng /mute:\n• /mute 12:00 — Im lặng đến 12:00 giờ VN\n• /mute 30m hoặc /mute 2h — Im lặng trong 30 phút / 2 tiếng\n• /mute (hoặc /mute forever) — Im lặng cho đến khi Admin/Owner gõ /unmute hoặc cho phép nói lại",
        );
        return;
      }
    }

    const timing = computeMuteUntilMs({ durationMinutes, untilTimeVn });
    const state = await store.setGroupMute(ctx.chat.id, {
      mutedUntilMs: timing.mutedUntilMs,
      untilLabel: timing.untilLabel,
      mutedBy: getDisplayName(ctx),
    });
    engagementEngine.closeFloor(ctx.chat.id);
    await audit.log({
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:mute",
      target: `group:${ctx.chat.id}`,
      status: "allowed",
      detail: state.untilLabel,
    });
    const untilPhrase =
      state.mutedUntilMs === null ? state.untilLabel : `đến ${state.untilLabel}`;
    await sendLongReply(
      ctx,
      `🔇 Đã bật chế độ im lặng cứng ${untilPhrase}. Bot sẽ không trả lời bất kỳ ai cho đến hết giờ hoặc khi Admin/Owner dùng /unmute (hoặc nhắn cho phép nói lại).`,
    );
  });

  bot.command("unmute", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/unmute");
    if (!role || !ctx.chat || !ctx.from) return;
    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /unmute chỉ dùng trong nhóm chat.");
      return;
    }

    await store.clearGroupMute(ctx.chat.id);
    await audit.log({
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:unmute",
      target: `group:${ctx.chat.id}`,
      status: "allowed",
    });
    await sendLongReply(ctx, `🔊 Đã mở khoá im lặng! ${config.botWakeName} quay lại nói chuyện bình thường rồi nhé!`);
  });

  // === /chatmode [strict|followup|lurker|social|party] — Multi-Mode Conversational Engagement ===
  bot.command("chatmode", async (ctx) => {
    const raw = (ctx.match ?? "").trim().toLowerCase();
    const isMutating = raw.length > 0;
    const role = await resolveRoleOrNotify(ctx, isMutating, "/chatmode");
    if (!role || !ctx.chat || !ctx.from) return;

    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /chatmode chỉ áp dụng cho nhóm chat.");
      return;
    }

    if (!isMutating) {
      const [current, customLimit] = await Promise.all([
        store.getGroupChatMode(ctx.chat.id),
        store.getGroupChatModeLimit(ctx.chat.id),
      ]);
      const budget = engagementEngine.getBudgetStatus(ctx.chat.id, current, customLimit);
      const list = (Object.keys(CHAT_MODE_PROFILES) as GroupChatMode[])
        .map((m) => `${m === current ? "👉" : "•"} ${m}: ${CHAT_MODE_PROFILES[m].description}`)
        .join("\n");
      const maxLabel =
        budget.maxIn30Min === "unlimited"
          ? "∞ (không giới hạn)"
          : `${budget.maxIn30Min}${budget.isCustomLimit ? " (tùy chỉnh)" : ""}`;
      const budgetLine =
        budget.maxIn30Min !== 0
          ? `\n📊 Trần 30 phút gần nhất: ${budget.usedIn30Min}/${maxLabel} lượt | Tin người thật từ lần chen trước: ${budget.humanMsgsSinceLast}/${budget.minHumanMsgs}`
          : "";
      await sendLongReply(
        ctx,
        `🎭 Chế độ tương tác hiện tại: ${describeChatMode(current)}${budgetLine}\n\nCác chế độ hỗ trợ (Admin/Owner):\n${list}\n\n⚙️ Chỉnh trần 30 phút:\n• /chatmode limit <số> (vd: /chatmode limit 10)\n• /chatmode limit unlimited (bỏ trần 30p)\n• /chatmode limit default (về mặc định)`,
      );
      return;
    }

    if (raw.startsWith("limit")) {
      const val = raw.slice(5).trim();
      if (!val) {
        await sendLongReply(
          ctx,
          "Cách dùng: /chatmode limit <số 1-200 | unlimited | default>",
        );
        return;
      }
      if (val === "default" || val === "reset") {
        await store.setGroupChatModeLimit(ctx.chat.id, null, getDisplayName(ctx));
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:chatmode_limit",
          target: `group:${ctx.chat.id}`,
          status: "allowed",
          detail: "default",
        });
        await sendLongReply(ctx, "⚙️ Đã đặt lại trần tương tác 30 phút về mặc định theo chế độ hiện tại.");
        return;
      }
      if (val === "unlimited" || val === "unlimit" || val === "0" || val === "off" || val === "none") {
        await store.setGroupChatModeLimit(ctx.chat.id, "unlimited", getDisplayName(ctx));
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:chatmode_limit",
          target: `group:${ctx.chat.id}`,
          status: "allowed",
          detail: "unlimited",
        });
        await sendLongReply(
          ctx,
          "🚀 Đã BỎ TRẦN 30 phút (unlimited) cho chế độ tương tác tự nhiên của nhóm này! (Vẫn giữ chống tranh lời & cooldown an toàn 20s giữa 2 lượt tự chen.)",
        );
        return;
      }
      const parsedNum = Number(val);
      if (!Number.isInteger(parsedNum) || parsedNum < 1 || parsedNum > 200) {
        await sendLongReply(ctx, "❌ Số lượt tối đa phải là số nguyên từ 1 đến 200 (hoặc `unlimited` / `default`).");
        return;
      }
      const saved = await store.setGroupChatModeLimit(ctx.chat.id, parsedNum, getDisplayName(ctx));
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:chatmode_limit",
        target: `group:${ctx.chat.id}`,
        status: "allowed",
        detail: String(saved),
      });
      await sendLongReply(ctx, `⚙️ Đã đặt trần tự bắt chuyện của nhóm này thành tối đa ${saved} lần / 30 phút.`);
      return;
    }

    const normalizedMode = (raw === "off" ? "strict" : raw === "on" ? "social" : raw) as GroupChatMode;
    if (!VALID_GROUP_CHAT_MODES.has(normalizedMode)) {
      await sendLongReply(
        ctx,
        "❌ Chế độ không hợp lệ. Chỉ chấp nhận: strict | followup | lurker | social | party",
      );
      return;
    }

    const updated = await store.setGroupChatMode(ctx.chat.id, normalizedMode, getDisplayName(ctx));
    if (updated === "strict") {
      engagementEngine.closeFloor(ctx.chat.id);
    }
    await audit.log({
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:chatmode",
      target: `group:${ctx.chat.id}`,
      status: "allowed",
      detail: updated,
    });
    await sendLongReply(ctx, `🎭 Đã chuyển chế độ nhóm này sang: ${describeChatMode(updated)}`);
  });

  // === /voice [echo off|long|on] ===
  bot.command("voice", async (ctx) => {
    const raw = ctx.match.trim().toLowerCase().replace(/^echo\s+/, "").trim();
    const isMutating = raw !== "" && raw !== "status" && raw !== "show";
    const role = await resolveRoleOrNotify(ctx, isMutating, "/voice");
    if (!role || !ctx.chat || !ctx.from) return;

    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(
        ctx,
        "🎙️ Trong DM, bot luôn chuyển giọng nói sang chữ và trả lời trực tiếp. Lệnh `/voice echo off|long|on` dùng cho nhóm chat.",
      );
      return;
    }

    const describeVoiceEcho = (m: VoiceEchoMode): string =>
      m === "off"
        ? "off — tắt in dòng 'Nghe được...' (bot âm thầm nghe hiểu & trả lời/hành động khi cần)"
        : m === "long_only"
          ? "long_only — chỉ in text với voice/audio dài (>30s hoặc >=200 ký tự)"
          : "on — luôn in text sau mọi tin nhắn voice";

    if (!isMutating) {
      const current = await store.getGroupVoiceEchoMode(ctx.chat.id);
      await sendLongReply(
        ctx,
        [
          `🎙️ Chế độ hiển thị chữ sau voice của nhóm: ${describeVoiceEcho(current)}`,
          `• Model STT cục bộ: ${deps.localTranscriber?.modelId ?? "off"} + hiệu đính đồng âm theo ngữ cảnh nhóm`,
          "• Admin đổi nhanh: /voice off | /voice long | /voice on",
        ].join("\n"),
      );
      return;
    }

    const mapped = (raw === "long" ? "long_only" : raw) as VoiceEchoMode;
    if (!VALID_VOICE_ECHO_MODES.has(mapped)) {
      await sendLongReply(ctx, "❌ Tuỳ chọn không hợp lệ. Dùng: /voice off | /voice long | /voice on");
      return;
    }

    const saved = await store.setGroupVoiceEchoMode(ctx.chat.id, mapped, getDisplayName(ctx));
    await audit.log({
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:voice_echo",
      target: `group:${ctx.chat.id}`,
      status: "allowed",
      detail: saved,
    });
    await sendLongReply(ctx, `🎙️ Đã cập nhật hiển thị chữ voice của nhóm: ${describeVoiceEcho(saved)}`);
  });

  // === /newchat ===
  bot.command("newchat", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/newchat");
    if (!role || !ctx.chat || !ctx.from) return;
    const sessionKey = `chat:${ctx.chat.id}`;
    await aiProvider.resetSession(sessionKey);
    chatHistories.delete(ctx.chat.id);
    threadTracker.clearGroup(ctx.chat.id);
    engagementEngine.closeFloor(ctx.chat.id);
    const chatTitle = "title" in ctx.chat ? ctx.chat.title : undefined;
    const nextTitle = buildConversationTitle(
      config.botWakeName,
      ctx.chat.type,
      chatTitle,
      getDisplayName(ctx),
    );
    await sendLongReply(ctx, `🆕 Đã đặt lại phiên hội thoại! Tin nhắn tiếp theo sẽ tạo conversation mới: "${nextTitle}".`);
  });

  // === /ask ===
  bot.command("ask", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/ask");
    if (!role) return;

    const prompt = ctx.match.trim();
    if (!prompt) {
      await sendLongReply(ctx, `Cách dùng: /ask <câu hỏi> hoặc gọi "${config.botWakeName} <câu hỏi>".`);
      return;
    }
    void handleAiQuery(ctx, prompt, role).catch((err) => {
      console.error("[/ask] Unhandled chat task error:", err);
    });
  });


  // === /members — List & sync known human members of THIS group ===
  bot.command("members", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/members");
    if (!role || !ctx.chat) return;
    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /members dùng trong nhóm chat.");
      return;
    }

    await memberRoster.syncAdmins(ctx.chat.id, ctx.api, true);
    const members = await memberRoster.getMembers(ctx.chat.id);
    if (members.length === 0) {
      await sendLongReply(ctx, "👥 Chưa ghi nhận thành viên nào trong nhóm này (hãy nhắn vài câu để bot ghi nhận).");
      return;
    }
    const list = members
      .map((m, idx) => `${idx + 1}. ${m.displayName}${m.username ? ` (@${m.username})` : ""}${m.isAdmin ? " [Admin]" : ""}`)
      .join("\n");
    await sendLongReply(ctx, `👥 Danh sách thành viên đã ghi nhận trong nhóm này (${members.length}):\n${list}`);
  });

  // === /jobs, /job, /deljob — Per-Group Scheduled Jobs (UTC+7) ===
  const formatJobsList = (jobs: ScheduledJob[]): string => {
    if (jobs.length === 0) {
      return "⏰ Nhóm này chưa có job tự động nào.\nAdmin dùng `/job add 08:15 daily Chúc buổi sáng anh em` hoặc nhắn tự nhiên gọi bot tạo job.";
    }
    return [
      `⏰ Danh sách job tự động của nhóm (${jobs.length}, giờ VN UTC+7):`,
      ...jobs.map((j) => {
        const status = j.enabled ? "🟢 BẬT" : "⏸️ TẮT";
        const last = j.lastRunAt ? ` | lần cuối: ${j.lastStatus ?? "ok"}` : "";
        return `• [${j.id}] ${status} — ${describeJobSchedule(j)} (${j.mode})${last}\n  ↳ ${j.prompt}`;
      }),
      "",
      "Lệnh Admin: `/job test <id>` | `/job pause <id>` | `/job resume <id>` | `/deljob <id>`",
    ].join("\n");
  };

  bot.command("jobs", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/jobs");
    if (!role || !ctx.chat) return;
    const jobs = await jobScheduler.listJobs(ctx.chat.id);
    await sendLongReply(ctx, formatJobsList(jobs));
  });

  bot.command("deljob", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/deljob");
    if (!role || !ctx.chat || !ctx.from) return;
    const jobId = ctx.match.trim();
    if (!jobId) {
      await sendLongReply(ctx, "Cách dùng: `/deljob <mã_job>` (xem mã bằng `/jobs`).");
      return;
    }
    const removed = await jobScheduler.deleteJob(ctx.chat.id, jobId);
    await audit.log({
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:deljob",
      target: `job:${jobId}`,
      status: removed ? "allowed" : "error",
    });
    await sendLongReply(
      ctx,
      removed
        ? `🗑️ Đã xóa job [${removed.id}] (${describeJobSchedule(removed)}).`
        : `⚠️ Không tìm thấy job [${jobId}] trong nhóm này.`,
    );
  });

  bot.command("job", async (ctx) => {
    const arg = ctx.match.trim();
    const isListOnly = !arg || arg === "list";
    const role = await resolveRoleOrNotify(ctx, !isListOnly, "/job");
    if (!role || !ctx.chat || !ctx.from) return;

    if (isListOnly) {
      const jobs = await jobScheduler.listJobs(ctx.chat.id);
      await sendLongReply(ctx, formatJobsList(jobs));
      return;
    }

    const tokens = arg.split(/\s+/);
    const sub = tokens[0]?.toLowerCase() ?? "";

    try {
      if (sub === "add" || sub === "text" || sub === "digest") {
        const timeToken = tokens[1];
        const maybeRepeat = tokens[2]?.toLowerCase();
        const validRepeats: JobRepeatKind[] = ["daily", "weekdays", "weekly", "once"];
        let repeat: JobRepeatKind = sub === "digest" ? "weekdays" : "daily";
        let promptStartIdx = 2;
        let dayOfWeek: number | undefined;

        if (maybeRepeat && validRepeats.includes(maybeRepeat as JobRepeatKind)) {
          repeat = maybeRepeat as JobRepeatKind;
          promptStartIdx = 3;
          if (repeat === "weekly" && tokens[3] && /^[0-6]$/.test(tokens[3])) {
            dayOfWeek = Number(tokens[3]);
            promptStartIdx = 4;
          }
        }

        const rawPromptText = tokens.slice(promptStartIdx).join(" ").trim();
        const promptText =
          rawPromptText ||
          (sub === "digest"
            ? "Tóm tắt ngắn gọn diễn biến hôm nay của nhóm: các quyết định quan trọng, link/tài nguyên đã chia sẻ, và việc cần làm tiếp theo."
            : "");
        if (!timeToken || !promptText) {
          await sendLongReply(
            ctx,
            "Cách dùng `/job`:\n• `/job add 08:15 daily Chúc buổi sáng từng người trong nhóm`\n• `/job digest 17:30 weekdays` (tự tóm tắt cuối ngày)\n• `/job text 17:30 daily Hết giờ làm rồi anh em ơi!`\n• `/job test <id>` | `/job pause <id>` | `/job resume <id>` | `/deljob <id>`",
          );
          return;
        }

        const job = await jobScheduler.createJob({
          chatId: ctx.chat.id,
          time: timeToken,
          repeat,
          dayOfWeek,
          mode: sub === "text" ? "text" : sub === "digest" ? "digest" : "ai",
          prompt: promptText,
          createdBy: getDisplayName(ctx),
        });
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:job_add",
          target: `job:${job.id}`,
          status: "allowed",
          detail: `${job.repeat} ${job.time} (${job.mode})`,
        });
        await sendLongReply(
          ctx,
          `⏰ Đã tạo job [${job.id}] — ${describeJobSchedule(job)} (giờ VN, mode=${job.mode}).\nDùng \`/job test ${job.id}\` để chạy thử ngay!`,
        );
        return;
      }

      if (sub === "pause" || sub === "resume") {
        const jobId = tokens[1];
        if (!jobId) {
          await sendLongReply(ctx, `Cách dùng: \`/job ${sub} <mã_job>\``);
          return;
        }
        const updated = await jobScheduler.setJobEnabled(ctx.chat.id, jobId, sub === "resume");
        await sendLongReply(
          ctx,
          updated
            ? `${updated.enabled ? "▶️ Đã bật lại" : "⏸️ Đã tạm dừng"} job [${updated.id}].`
            : `⚠️ Không tìm thấy job [${jobId}].`,
        );
        return;
      }

      if (sub === "test" || sub === "run") {
        const jobId = tokens[1];
        if (!jobId) {
          await sendLongReply(ctx, "Cách dùng: `/job test <mã_job>`");
          return;
        }
        const chatId = ctx.chat.id;
        await sendLongReply(ctx, `🚀 Đang chạy thử job [${jobId}] ngay bây giờ...`);
        void jobScheduler.runJobNow(chatId, jobId).catch((err) => {
          void bot.api
            .sendMessage(
              chatId,
              `❌ Chạy thử job [${jobId}] thất bại: ${err instanceof Error ? err.message : String(err)}`,
            )
            .catch(() => undefined);
        });
        return;
      }

      if (sub === "del" || sub === "delete" || sub === "rm") {
        const jobId = tokens[1];
        if (!jobId) {
          await sendLongReply(ctx, "Cách dùng: `/deljob <mã_job>`");
          return;
        }
        const removed = await jobScheduler.deleteJob(ctx.chat.id, jobId);
        await sendLongReply(
          ctx,
          removed ? `🗑️ Đã xóa job [${removed.id}].` : `⚠️ Không tìm thấy job [${jobId}].`,
        );
        return;
      }

      await sendLongReply(
        ctx,
        "Cách dùng `/job`:\n• `/jobs` — Xem danh sách job\n• `/job add 08:15 daily <nhiệm vụ>`\n• `/job digest 17:30 weekdays` — Tóm tắt cuối ngày\n• `/job text 17:30 daily <nội dung cố định>`\n• `/job test <id>` — Chạy thử ngay\n• `/job pause <id>` | `/job resume <id>` | `/deljob <id>`",
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /job: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

}
