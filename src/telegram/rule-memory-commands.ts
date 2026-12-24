import type { Bot, Context } from "grammy";
import type { AppConfig } from "../config/env.js";
import type { CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { GroupMemoryObserver } from "../storage/group-observer.js";
import { auditRulesMarkdown, type KnowledgeStore } from "../storage/knowledge-store.js";
import type { MediaLibraryStore } from "./media-library.js";

export interface RuleMemoryCommandsDeps {
  config: AppConfig;
  audit: AuditLogger;
  store: KnowledgeStore;
  observer: GroupMemoryObserver;
  mediaLibrary: MediaLibraryStore;
  isGroupChat: (chatType: string | undefined) => boolean;
  isAdminOrOwner: (role: CallerRole) => boolean;
  getDisplayName: (ctx: Context) => string;
  resolveRoleOrNotify: (ctx: Context, requireAdmin: boolean, actionName: string) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string, opts?: { allowLocalPaths?: boolean }) => Promise<number | undefined>;
}

export function registerRuleMemoryCommands(bot: Bot, deps: RuleMemoryCommandsDeps): void {
  const {
    config,
    audit,
    store,
    observer,
    mediaLibrary,
    isGroupChat,
    isAdminOrOwner,
    getDisplayName,
    resolveRoleOrNotify,
    sendLongReply,
  } = deps;

  // === /groupmem & /summarize ===
  bot.command("groupmem", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/groupmem");
    if (!role || !ctx.chat) return;
    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /groupmem dùng trong nhóm để xem bộ nhớ dài hạn tự tóm tắt của nhóm đó.");
      return;
    }
    const content = await store.getGroupLongTermMemory(ctx.chat.id);
    await sendLongReply(ctx, content);
  });

  bot.command("summarize", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/summarize");
    if (!role || !ctx.chat || !ctx.from) return;
    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /summarize chỉ áp dụng trong nhóm chat.");
      return;
    }
    const buffered = observer.getBufferedCount(ctx.chat.id);
    if (buffered === 0) {
      await sendLongReply(ctx, "ℹ️ Hiện chưa có tin nhắn mới nào cần tóm tắt.");
      return;
    }
    await sendLongReply(ctx, `⏳ Đang tóm tắt ${buffered} tin nhắn gần đây vào bộ nhớ dài hạn...`);
    try {
      const res = await observer.flushGroup(ctx.chat.id);
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:summarize",
        target: `chat:${ctx.chat.id}`,
        status: "allowed",
        detail: `summarized=${res.summarizedCount}, compacted=${res.compacted}`,
      });
      if (!res.summaryPreview) {
        await sendLongReply(ctx, `✅ Đã quét ${res.summarizedCount} tin nhắn — không có thông tin mới đáng lưu lâu dài.`);
      } else {
        const note = res.compacted ? "\n🗜️ Bộ nhớ dài hạn cũng đã được tự nén tối ưu (có lưu bản archive)." : "";
        await sendLongReply(ctx, `✅ Đã tóm tắt ${res.summarizedCount} tin nhắn vào bộ nhớ dài hạn:${note}\n\n${res.summaryPreview}`);
      }
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi tóm tắt: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // === Per-Member Personal Rules (/myrule) ===
  const handlePersonalRule = async (ctx: Context, role: CallerRole, arg: string): Promise<void> => {
    if (!ctx.chat || !ctx.from) return;
    const label = getDisplayName(ctx);
    const userId = ctx.from.id;

    try {
      if (!arg || arg === "show") {
        const rules = await store.getMemberRules(userId, label);
        await sendLongReply(ctx, rules);
        return;
      }

      if (arg.startsWith("add ")) {
        await store.addMemberRule(userId, arg.slice(4).trim(), label);
        await audit.log({
          chatId: ctx.chat.id,
          userId,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:myrule_add",
          target: `.bot/members/${userId}/RULES.md`,
          status: "allowed",
        });
        await sendLongReply(ctx, `✅ Đã thêm rule riêng cho ${label}.`);
        return;
      }

      if (arg.startsWith("set ") || arg.startsWith("set\n")) {
        await store.setMemberRules(userId, arg.slice(3).trim());
        await audit.log({
          chatId: ctx.chat.id,
          userId,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:myrule_set",
          target: `.bot/members/${userId}/RULES.md`,
          status: "allowed",
        });
        await sendLongReply(ctx, `✅ Đã cập nhật toàn bộ rule riêng của ${label}.`);
        return;
      }

      if (arg === "clear confirm") {
        await store.clearMemberRules(userId, label);
        await audit.log({
          chatId: ctx.chat.id,
          userId,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:myrule_clear",
          target: `.bot/members/${userId}/RULES.md`,
          status: "allowed",
        });
        await sendLongReply(ctx, `🧹 Đã xóa rule riêng của ${label}.`);
        return;
      }

      await sendLongReply(
        ctx,
        "Cách dùng /myrule (rule riêng của bạn):\n• /myrule — Xem rule riêng\n• /myrule add <quy tắc>\n• /myrule set <toàn bộ nội dung>\n• /myrule clear confirm",
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /myrule: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // === Per-Member Personal Memory (/mymem) ===
  const handlePersonalMemory = async (ctx: Context, role: CallerRole, arg: string): Promise<void> => {
    if (!ctx.chat || !ctx.from) return;
    const label = getDisplayName(ctx);
    const userId = ctx.from.id;

    try {
      if (!arg || arg === "show") {
        const mem = await store.getMemberMemory(userId, label);
        await sendLongReply(ctx, mem);
        return;
      }

      if (arg.startsWith("add ")) {
        await store.addMemberMemory(userId, arg.slice(4).trim(), label);
        await audit.log({
          chatId: ctx.chat.id,
          userId,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:mymem_add",
          target: `.bot/members/${userId}/MEMORY.md`,
          status: "allowed",
        });
        await sendLongReply(ctx, `🧠 Đã lưu bộ nhớ riêng cho ${label}.`);
        return;
      }

      if (arg.startsWith("search ")) {
        const q = arg.slice(7).trim();
        const matches = await store.searchMemberMemory(userId, q);
        if (matches.length === 0) {
          await sendLongReply(ctx, `🔎 Không tìm thấy bộ nhớ riêng nào khớp "${q}".`);
        } else {
          await sendLongReply(ctx, `🔎 Bộ nhớ riêng khớp "${q}":\n${matches.join("\n")}`);
        }
        return;
      }

      if (arg.startsWith("set ") || arg.startsWith("set\n")) {
        await store.setMemberMemory(userId, arg.slice(3).trim());
        await audit.log({
          chatId: ctx.chat.id,
          userId,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:mymem_set",
          target: `.bot/members/${userId}/MEMORY.md`,
          status: "allowed",
        });
        await sendLongReply(ctx, `✅ Đã cập nhật toàn bộ bộ nhớ riêng của ${label}.`);
        return;
      }

      if (arg === "clear confirm") {
        await store.clearMemberMemory(userId, label);
        await audit.log({
          chatId: ctx.chat.id,
          userId,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:mymem_clear",
          target: `.bot/members/${userId}/MEMORY.md`,
          status: "allowed",
        });
        await sendLongReply(ctx, `🧹 Đã xóa bộ nhớ riêng của ${label}.`);
        return;
      }

      await sendLongReply(
        ctx,
        "Cách dùng /mymem (bộ nhớ riêng của bạn):\n• /mymem — Xem bộ nhớ riêng\n• /mymem add <nội dung>\n• /mymem search <từ khóa>\n• /mymem set <toàn bộ nội dung>\n• /mymem clear confirm",
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /mymem: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  bot.command("myrule", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/myrule");
    if (!role) return;
    await handlePersonalRule(ctx, role, ctx.match.trim());
  });

  bot.command("mymem", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/mymem");
    if (!role) return;
    await handlePersonalMemory(ctx, role, ctx.match.trim());
  });

  // === Per-Member Bot Alias (/myalias) ===
  bot.command("myalias", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/myalias");
    if (!role || !ctx.chat || !ctx.from) return;

    const arg = ctx.match.trim();
    const label = getDisplayName(ctx);
    const userId = ctx.from.id;

    try {
      if (!arg || arg === "show") {
        const aliases = await store.getMemberAliases(userId);
        if (aliases.length === 0) {
          await sendLongReply(
            ctx,
            `🏷️ Bạn chưa đặt biệt danh riêng nào cho ${config.botWakeName}. Dùng \`/myalias add <biệt danh>\` hoặc nhắn trực tiếp: "${config.botWakeName} từ giờ gọi em là <biệt danh>".`,
          );
        } else {
          await sendLongReply(ctx, `🏷️ Biệt danh riêng của ${label} dành cho bot: ${aliases.map((a) => `"${a}"`).join(", ")}`);
        }
        return;
      }

      if (arg === "clear" || arg === "clear confirm") {
        await store.clearMemberAliases(userId, label);
        await sendLongReply(ctx, `🧹 Đã xóa toàn bộ biệt danh riêng của ${label}.`);
        return;
      }

      const alias = arg.startsWith("add ") ? arg.slice(4).trim() : arg;
      const aliases = await store.addMemberAlias(userId, alias, label);
      await store.addMemberRule(
        userId,
        `${label} gọi bot bằng biệt danh "${alias}" — hãy nhận diện và xưng hô đúng biệt danh này.`,
        label,
      );
      await audit.log({
        chatId: ctx.chat.id,
        userId,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:myalias_add",
        target: `.bot/members/${userId}/PROFILE.json`,
        status: "allowed",
        detail: alias,
      });
      await sendLongReply(
        ctx,
        `🏷️ Đã lưu biệt danh "${alias}" cho ${label}! Từ giờ bạn chỉ cần gọi "${alias}" ở bất kỳ đâu trong câu là bot tự nhận biết (hiện có: ${aliases.join(", ")}).`,
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /myalias: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // === Group-Wide Shared Bot Alias (/groupalias) ===
  bot.command("groupalias", async (ctx) => {
    const arg = ctx.match.trim();
    const isMutating = arg !== "" && arg !== "show";
    const role = await resolveRoleOrNotify(ctx, isMutating, "/groupalias");
    if (!role || !ctx.chat || !ctx.from) return;

    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /groupalias dùng trong nhóm chat. Trong DM hãy dùng /myalias.");
      return;
    }

    const label = getDisplayName(ctx);
    try {
      if (!isMutating) {
        const aliases = await store.getGroupAliases(ctx.chat.id);
        if (aliases.length === 0) {
          await sendLongReply(
            ctx,
            `🏷️ Nhóm chưa đặt biệt danh chung nào cho ${config.botWakeName}. Admin có thể dùng \`/groupalias add <biệt danh>\` (hoặc nói "cả nhóm gọi Cục Súc là <biệt danh>").`,
          );
        } else {
          await sendLongReply(
            ctx,
            `🏷️ Biệt danh chung cả nhóm dành cho bot: ${aliases.map((a) => `"${a}"`).join(", ")}`,
          );
        }
        return;
      }

      if (arg === "clear" || arg === "clear confirm") {
        await store.clearGroupAliases(ctx.chat.id, label);
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:groupalias_clear",
          target: `group:${ctx.chat.id}`,
          status: "allowed",
        });
        await sendLongReply(ctx, "🧹 Đã xóa toàn bộ biệt danh chung của nhóm.");
        return;
      }

      const alias = arg.startsWith("add ") ? arg.slice(4).trim() : arg;
      const aliases = await store.addGroupAlias(ctx.chat.id, alias, label);
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:groupalias_add",
        target: `group:${ctx.chat.id}`,
        status: "allowed",
        detail: alias,
      });
      await sendLongReply(
        ctx,
        `🏷️ Đã đặt biệt danh CHUNG "${alias}" cho cả nhóm! Từ giờ bất kỳ thành viên nào gọi "${alias}" ở bất kỳ đâu trong câu, bot sẽ tự nhận biết và trả lời (hiện có: ${aliases.join(", ")}).`,
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /groupalias: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // === Ambient Proactive Chime-In Toggle (/ambient [on|off]) ===
  bot.command("ambient", async (ctx) => {
    const arg = ctx.match.trim().toLowerCase();
    const isMutating = arg === "on" || arg === "off";
    const role = await resolveRoleOrNotify(ctx, isMutating, "/ambient");
    if (!role || !ctx.chat || !ctx.from) return;

    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /ambient chỉ dùng trong nhóm chat.");
      return;
    }

    const label = getDisplayName(ctx);
    if (!isMutating) {
      const enabled = await store.isGroupAmbientEnabled(ctx.chat.id);
      await sendLongReply(
        ctx,
        `🎭 Chế độ hóng chuyện (/ambient) trong nhóm hiện đang: **${enabled ? "BẬT" : "TẮT"}** (cooldown ${Math.round(config.ambientCooldownMs / 1000)}s).\nAdmin dùng \`/ambient on\` hoặc \`/ambient off\` để bật/tắt.`,
      );
      return;
    }

    const enable = arg === "on";
    await store.setGroupAmbientEnabled(ctx.chat.id, enable, label);
    await audit.log({
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: enable ? "cmd:ambient_on" : "cmd:ambient_off",
      target: `group:${ctx.chat.id}`,
      status: "allowed",
    });

    await sendLongReply(
      ctx,
      enable
        ? `🎭 Đã **BẬT** chế độ hóng chuyện (/ambient) cho nhóm! Bot sẽ tự góp lời khi thấy câu chuyện liên quan hoặc nói bóng gió về mình (bỏ qua tin rác/emoji, tối đa 1 lần mỗi ${Math.round(config.ambientCooldownMs / 1000)}s).`
        : "🔇 Đã **TẮT** chế độ hóng chuyện (/ambient). Bot sẽ chỉ trả lời khi được gọi tên, tag, reply hoặc dùng lệnh `/`.",
    );
  });

  // === Expressive Mode Toggle (/express [on|off]) ===
  bot.command("express", async (ctx) => {
    const arg = ctx.match.trim().toLowerCase();
    const isMutating = arg === "on" || arg === "off";
    const role = await resolveRoleOrNotify(ctx, isMutating, "/express");
    if (!role || !ctx.chat || !ctx.from) return;

    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /express dùng trong nhóm chat để bật/tắt tự thả reaction.");
      return;
    }

    const label = getDisplayName(ctx);
    if (!isMutating) {
      const [enabled, stats] = await Promise.all([
        store.isGroupExpressEnabled(ctx.chat.id),
        mediaLibrary.getStats(ctx.chat.id),
      ]);
      await sendLongReply(
        ctx,
        [
          `😎 Chế độ biểu cảm & tự thả icon (/express): **${enabled ? "BẬT" : "TẮT"}** (cooldown ${Math.round(config.expressReactionCooldownMs / 1000)}s).`,
          `🎞️ Kho nhóm hiện có: ${stats.stickers} sticker, ${stats.gifs} GIF, ${stats.memes} meme.`,
          `📦 Bộ sticker sẵn có: ${stats.packs.join(", ") || "(chưa có)"}`,
          "Admin dùng `/express on` hoặc `/express off` để bật/tắt. Mọi thành viên đều có thể dùng `/meme`, `/gif`, `/savememe`, `/addpack`.",
        ].join("\n"),
      );
      return;
    }

    const enable = arg === "on";
    await store.setGroupExpressEnabled(ctx.chat.id, enable, label);
    await audit.log({
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: enable ? "cmd:express_on" : "cmd:express_off",
      target: `group:${ctx.chat.id}`,
      status: "allowed",
    });
    await sendLongReply(
      ctx,
      enable
        ? `😎 Đã **BẬT** chế độ biểu cảm (/express)! ${config.botWakeName} sẽ tự thả icon reaction vào tin nhắn hay/hài trong nhóm (tối đa 1 lần mỗi ${Math.round(config.expressReactionCooldownMs / 1000)}s).`
        : `🔕 Đã **TẮT** tự thả icon reaction ngẫu nhiên. ${config.botWakeName} vẫn gửi meme/GIF/sticker khi được gọi hoặc dùng lệnh.`,
    );
  });

  // === /rule (Admin in Group -> isolated Group RULES.md cloned from global; Owner in DM -> Global template; Member -> personal RULES.md) ===
  bot.command("rule", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/rule");
    if (!role || !ctx.chat || !ctx.from) return;

    const arg = ctx.match.trim();
    if (!isAdminOrOwner(role)) {
      await handlePersonalRule(ctx, role, arg);
      return;
    }

    const inGroup = isGroupChat(ctx.chat.type);
    const targetPath = inGroup
      ? `.bot/groups/${String(ctx.chat.id).replace("-", "m")}/RULES.md`
      : ".bot/RULES.md";
    const scopeLabel = inGroup ? "nhóm này" : "mẫu Global";

    try {
      if (!arg || arg === "show") {
        const rules = inGroup ? await store.getGroupRules(ctx.chat.id) : await store.getRules();
        await sendLongReply(ctx, rules);
        return;
      }

      if (arg === "audit") {
        const rules = inGroup ? await store.getGroupRules(ctx.chat.id) : await store.getRules();
        const report = auditRulesMarkdown(rules);
        const lines: string[] = [
          `🔎 Rà soát RULES.md của ${scopeLabel} (${report.rules.length} dòng rule):`,
        ];
        if (report.findings.length === 0) {
          lines.push("✅ Không phát hiện rule hết hạn, trùng lặp hay xung đột nào!");
        } else {
          lines.push(`⚠️ Phát hiện ${report.findings.length} mục nên dọn:`);
          for (const f of report.findings) {
            const tag =
              f.kind === "expired"
                ? "⏰ Hết hạn"
                : f.kind === "duplicate"
                  ? "♻️ Trùng lặp"
                  : "⚔️ Xung đột/Huỷ cũ";
            lines.push(`• #${f.index} [${tag}] ${f.reason}\n   ↳ ${f.text.slice(0, 140)}`);
          }
          const suggestedIds = Array.from(new Set(report.findings.map((f) => f.index))).join(" ");
          lines.push(
            "",
            `🧹 Để xoá nhanh các dòng trên, Admin gõ: /rule remove ${suggestedIds}`,
          );
        }
        lines.push("", "📋 Danh sách đánh số hiện tại:");
        for (const r of report.rules) {
          lines.push(`${r.index}. ${r.text.slice(0, 140)}`);
        }
        await sendLongReply(ctx, lines.join("\n"));
        return;
      }

      if (arg.startsWith("remove ")) {
        const nums = arg
          .slice(7)
          .trim()
          .split(/[\s,]+/)
          .map((s) => Number(s))
          .filter((n) => Number.isInteger(n) && n >= 1);
        if (nums.length === 0) {
          await sendLongReply(ctx, "⚠️ Cú pháp: /rule remove <số_1> [số_2 ...] (xem số bằng /rule audit)");
          return;
        }
        const res = await store.removeRuleIndices(inGroup ? ctx.chat.id : null, nums);
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:rule_remove",
          target: targetPath,
          status: "allowed",
          detail: `removed=${res.removed.length} indices=${nums.join(",")}`,
        });
        if (res.removed.length === 0) {
          await sendLongReply(ctx, "⚠️ Không tìm thấy dòng rule khớp các số đã nhập.");
        } else {
          await sendLongReply(
            ctx,
            `🧹 Đã xoá ${res.removed.length} dòng rule khỏi ${scopeLabel} (còn ${res.remainingCount} rule):\n${res.removed.map((r) => `- ${r.slice(0, 120)}`).join("\n")}`,
          );
        }
        return;
      }

      if (arg.startsWith("add ")) {
        const text = arg.slice(4).trim();
        if (inGroup) {
          await store.addGroupRule(ctx.chat.id, text, getDisplayName(ctx));
        } else {
          await store.addRule(text, getDisplayName(ctx));
        }
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:rule_add",
          target: targetPath,
          status: "allowed",
        });
        await sendLongReply(ctx, `✅ Đã thêm rule mới cho ${scopeLabel}.`);
        return;
      }

      if (arg.startsWith("set ") || arg.startsWith("set\n")) {
        const md = arg.slice(3).trim();
        if (inGroup) {
          await store.setGroupRules(ctx.chat.id, md);
        } else {
          await store.setRules(md);
        }
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:rule_set",
          target: targetPath,
          status: "allowed",
        });
        await sendLongReply(ctx, `✅ Đã cập nhật toàn bộ RULES.md của ${scopeLabel}.`);
        return;
      }

      if (arg === "clear confirm") {
        if (inGroup) {
          await store.clearGroupRules(ctx.chat.id);
        } else {
          await store.clearRules();
        }
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:rule_clear",
          target: targetPath,
          status: "allowed",
        });
        await sendLongReply(
          ctx,
          inGroup
            ? "🧹 Đã đặt lại RULES.md của nhóm này về bản clone sạch từ mẫu Global."
            : "🧹 Đã khôi phục RULES.md mẫu Global về mặc định.",
        );
        return;
      }

      await sendLongReply(
        ctx,
        `Cách dùng /rule (Admin = rule riêng của ${scopeLabel}, /myrule = rule cá nhân):\n• /rule — Xem RULES.md\n• /rule add <quy tắc>\n• /rule set <toàn bộ nội dung>\n• /rule clear confirm`,
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /rule: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // === /mem & /memory (Admin in Group -> isolated Group MEMORY.md; Owner in DM -> Global MEMORY.md; Member -> personal MEMORY.md) ===
  const memHandler = async (ctx: Context): Promise<void> => {
    const role = await resolveRoleOrNotify(ctx, false, "/mem");
    if (!role || !ctx.chat || !ctx.from) return;

    const arg = typeof ctx.match === "string" ? ctx.match.trim() : "";
    if (!isAdminOrOwner(role)) {
      await handlePersonalMemory(ctx, role, arg);
      return;
    }

    const inGroup = isGroupChat(ctx.chat.type);
    const targetPath = inGroup
      ? `.bot/groups/${String(ctx.chat.id).replace("-", "m")}/MEMORY.md`
      : ".bot/MEMORY.md";
    const scopeLabel = inGroup ? "nhóm này" : "Global (DM)";

    try {
      if (!arg || arg === "show") {
        const memory = inGroup ? await store.getGroupMemory(ctx.chat.id) : await store.getMemory();
        await sendLongReply(ctx, memory);
        return;
      }

      if (arg.startsWith("add ")) {
        const text = arg.slice(4).trim();
        if (inGroup) {
          await store.addGroupMemory(ctx.chat.id, text, getDisplayName(ctx));
        } else {
          await store.addMemory(text, getDisplayName(ctx));
        }
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:mem_add",
          target: targetPath,
          status: "allowed",
        });
        await sendLongReply(ctx, `🧠 Đã ghi nhớ thông tin mới vào bộ nhớ riêng của ${scopeLabel}.`);
        return;
      }

      if (arg.startsWith("search ")) {
        const q = arg.slice(7).trim();
        const matches = inGroup
          ? await store.searchGroupMemory(ctx.chat.id, q)
          : await store.searchMemory(q);
        if (matches.length === 0) {
          await sendLongReply(ctx, `🔎 Không tìm thấy bộ nhớ nào của ${scopeLabel} khớp "${q}".`);
        } else {
          await sendLongReply(ctx, `🔎 Kết quả trong bộ nhớ ${scopeLabel} cho "${q}":\n${matches.join("\n")}`);
        }
        return;
      }

      if (arg.startsWith("set ") || arg.startsWith("set\n")) {
        const md = arg.slice(3).trim();
        if (inGroup) {
          await store.setGroupMemory(ctx.chat.id, md);
        } else {
          await store.setMemory(md);
        }
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:mem_set",
          target: targetPath,
          status: "allowed",
        });
        await sendLongReply(ctx, `✅ Đã cập nhật toàn bộ MEMORY.md của ${scopeLabel}.`);
        return;
      }

      if (arg === "clear confirm") {
        if (inGroup) {
          await store.clearGroupMemory(ctx.chat.id);
        } else {
          await store.clearMemory();
        }
        await audit.log({
          chatId: ctx.chat.id,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:mem_clear",
          target: targetPath,
          status: "allowed",
        });
        await sendLongReply(ctx, `🧹 Đã xóa bộ nhớ MEMORY.md của ${scopeLabel} về mặc định.`);
        return;
      }

      await sendLongReply(
        ctx,
        `Cách dùng /mem (Admin = bộ nhớ riêng của ${scopeLabel}, /mymem = bộ nhớ cá nhân):\n• /mem — Xem MEMORY.md\n• /mem add <nội dung>\n• /mem search <từ khóa>\n• /mem set <toàn bộ nội dung>\n• /mem clear confirm`,
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /mem: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  bot.command("mem", memHandler);
  bot.command("memory", memHandler);

}
