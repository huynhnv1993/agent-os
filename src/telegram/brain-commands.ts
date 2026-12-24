import { InlineKeyboard, InputFile, type Bot, type Context } from "grammy";
import type { CognitiveAutoCompiler } from "../ai/cognitive-compiler.js";
import type { TextEmbedder } from "../ai/local-embedder.js";
import type { CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import {
  computeTemporalFreshness,
  embedCognitiveAssetAllAspects,
  type CognitiveAssetStore,
  type CognitiveAssetType,
} from "../storage/cognitive-asset-store.js";
import type { EntityGraphStore } from "../storage/entity-graph.js";
import type { GroupMemoryDb } from "../storage/group-memory-db.js";

export interface BrainCommandsDeps {
  cognitiveStore: CognitiveAssetStore;
  cognitiveCompiler?: CognitiveAutoCompiler | undefined;
  memoryDb?: GroupMemoryDb | undefined;
  entityGraph?: EntityGraphStore | undefined;
  sandbox: SandboxFs;
  embedder?: TextEmbedder | undefined;
  audit: AuditLogger;
  resolveRoleOrNotify: (
    ctx: Context,
    requireAdmin: boolean,
    actionName: string,
  ) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string) => Promise<void>;
  getDisplayName: (ctx: Context) => string;
}

const VALID_TYPES = new Set<CognitiveAssetType>([
  "data",
  "algorithm",
  "playbook",
  "idea",
  "mental_model",
  "wisdom",
]);

/**
 * Registers `/brain` — Governance, Inspection, Global Vault Promotion, Migration,
 * Darwinian Pruning, and Portable Export (`md` / `json` / `skill`) for v13 Cognitive OS.
 */
export function registerBrainCommands(bot: Bot, deps: BrainCommandsDeps): void {
  const {
    cognitiveStore,
    cognitiveCompiler,
    memoryDb,
    entityGraph,
    sandbox,
    embedder,
    audit,
    resolveRoleOrNotify,
    sendLongReply,
    getDisplayName,
  } = deps;

  const collectGroupEntityTerms = (chatId: number): string[] => {
    if (!entityGraph) return [];
    const terms: string[] = [];
    for (const ent of entityGraph.listEntities(chatId)) {
      if (ent.canonicalName) terms.push(ent.canonicalName);
      if (ent.username) terms.push(ent.username);
      for (const al of ent.aliases) terms.push(al);
    }
    return terms;
  };

  bot.command("brain", async (ctx) => {
    const rawArg = (ctx.match ?? "").trim();
    const tokens = rawArg.split(/\s+/).filter(Boolean);
    const sub = (tokens[0] ?? "").toLowerCase();

    const isMutating = sub === "migrate" || sub === "prune" || sub === "rollback" || sub === "mine";
    const role = await resolveRoleOrNotify(ctx, isMutating, sub ? `/brain ${sub}` : "/brain");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const callerIsAdmin = role === "admin" || role === "owner";

    // Default `/brain`: compact overview of Group Cognitive OS + Global Vault
    if (!sub || sub === "stats" || sub === "status") {
      const stats = cognitiveStore.getStats(chatId);
      const topGroup = cognitiveStore.listAssets(chatId, { limit: 5 });
      const topVault = cognitiveStore.listAssets("vault", { limit: 3 });

      const typeSummary =
        Object.entries(stats.groupByType)
          .map(([t, c]) => `${t}=${c}`)
          .join(" | ") || "(trống)";
      const lifeSummary =
        Object.entries(stats.groupByLifecycle)
          .map(([l, c]) => `${l}=${c}`)
          .join(" | ") || "(trống)";

      const lines = [
        `🧬 Bộ não Tiến hóa (Cognitive OS v13):`,
        `• Tài sản nhóm hiện có: ${stats.groupTotal} (${typeSummary})`,
        `• Vòng đời chọn lọc: ${lifeSummary}`,
        `• Global Vault (dùng chung liên nhóm, đã khử danh tính): ${stats.vaultTotal} tài sản | Liên kết Zettelkasten: ${stats.linksCount}`,
        "",
        ...(topGroup.length > 0
          ? [
              "⭐ Top tài sản nổi bật trong nhóm:",
              ...topGroup.map(
                (a) =>
                  `• [${a.id}] (${a.assetType} v${a.version} | ${a.lifecycle} | fit=${a.fitnessScore}) ${a.title}`,
              ),
              "",
            ]
          : []),
        ...(topVault.length > 0
          ? [
              "🌍 Global Vault nổi bật:",
              ...topVault.map(
                (a) => `• [${a.id}] (${a.assetType} v${a.version} | fit=${a.fitnessScore}) ${a.title}`,
              ),
              "",
            ]
          : []),
        "🔧 Lệnh nhanh:",
        "• /brain list [playbook|algorithm|mental_model|idea|wisdom|data|vault]",
        "• /brain show <mã> | /brain versions <mã> — Xem chi tiết & lịch sử phiên bản",
        "• /brain nominees — Xem tài sản đã xác thực sẵn sàng đề cử lên Global Vault",
        "• /brain export [md|json|skill] [mã] — Xuất file Obsidian MD / JSON / SKILL.md",
        ...(callerIsAdmin
          ? [
              "• /brain rollback <mã> <v> — [Admin] Khôi phục an toàn về phiên bản cũ",
              "• /brain mine — [Admin] Quét hội thoại & quyết định thụ động nạp tài sản mới",
              "• /brain migrate | /brain prune — [Admin] Nâng cấp KB cũ / Chọn lọc đào thải",
            ]
          : []),
      ];
      await sendLongReply(ctx, lines.join("\n"));
      return;
    }

    if (sub === "list") {
      const filter = (tokens[1] ?? "").toLowerCase();
      const target: number | "vault" = filter === "vault" ? "vault" : chatId;
      const assetType = VALID_TYPES.has(filter as CognitiveAssetType)
        ? (filter as CognitiveAssetType)
        : undefined;
      const items = cognitiveStore.listAssets(target, { assetType, limit: 8 });
      if (items.length === 0) {
        await sendLongReply(
          ctx,
          filter === "vault"
            ? "🌍 Global Vault hiện chưa có tài sản nào. Owner/Admin có thể duyệt thăng hạng tài sản nhóm lên Vault bằng nút bên dưới `/brain list`."
            : "🧬 Nhóm chưa có tài sản tri thức nào khớp bộ lọc. Gõ `/brain migrate` để chuyển hóa kho KB hiện có hoặc đặt bài toán thực chất để bot tự biên dịch!",
        );
        return;
      }

      await sendLongReply(
        ctx,
        `🧬 Danh sách ${items.length} tài sản tri thức (${target === "vault" ? "GLOBAL VAULT" : "NHÓM NÀY"}${assetType ? ` — loại: ${assetType}` : ""}):`,
      );

      for (const a of items.slice(0, 6)) {
        const fresh = computeTemporalFreshness(a);
        const card = [
          `🧩 [${a.id}] (${a.assetType} v${a.version} | ${a.lifecycle} | fit=${a.fitnessScore} | +${a.helpedCount}/-${a.regressedCount}${fresh.stale ? " | ⚠️ Cũ >90d" : ""})`,
          `• Tiêu đề: ${a.title}`,
          `• Cơ chế: ${a.coreMechanism.slice(0, 220)}`,
          ...(a.executableDsl ? [`• ⚡ Giải thuật chạy CPU: ${String(a.executableDsl.mode ?? "dsl")}`] : []),
        ].join("\n");

        if (callerIsAdmin) {
          const kb = new InlineKeyboard();
          if (target !== "vault") {
            kb.text("🌍 Lên Global Vault", `br:vlt:${a.id}`);
          }
          if (a.lifecycle !== "verified" && a.lifecycle !== "canonical") {
            kb.text("✅ Verified", `br:ver:${a.id}`);
          }
          kb.text("☠️ Đào thải", `br:ext:${a.id}`);
          await ctx.reply(card, { reply_markup: kb }).catch(() => undefined);
        } else {
          await ctx.reply(card).catch(() => undefined);
        }
      }
      return;
    }

    if (sub === "show") {
      const targetId = tokens[1]?.trim();
      if (!targetId) {
        await sendLongReply(ctx, "⚠️ Cú pháp: /brain show <mã_tài_sản> (xem mã bằng `/brain list`)");
        return;
      }
      const asset = cognitiveStore.findAssetAcrossScopes(chatId, targetId);
      if (!asset) {
        await sendLongReply(ctx, `❌ Không tìm thấy tài sản tri thức mã "${targetId}".`);
        return;
      }
      const md = cognitiveStore.exportAssetsAsMarkdown(chatId, [asset]);
      await sendLongReply(ctx, md);
      return;
    }

    if (sub === "versions") {
      const targetId = tokens[1]?.trim();
      if (!targetId) {
        await sendLongReply(ctx, "⚠️ Cú pháp: /brain versions <mã_tài_sản>");
        return;
      }
      const targetScope: number | "vault" = targetId.startsWith("vlt_") ? "vault" : chatId;
      const snaps = cognitiveStore.listAssetVersions(targetScope, targetId);
      if (snaps.length === 0) {
        await sendLongReply(ctx, `ℹ️ Chưa có bản chụp phiên bản (snapshot) nào cho mã "${targetId}".`);
        return;
      }
      await sendLongReply(
        ctx,
        [
          `🕰️ Lịch sử phiên bản của [${targetId}] (${snaps.length} snapshot):`,
          ...snaps.map(
            (s) => `• v${s.version} (${s.createdAt.slice(0, 10)} | ${s.source}): ${s.note}\n  ↳ ${s.title.slice(0, 80)}`,
          ),
          "",
          "💡 Admin có thể khôi phục bằng: `/brain rollback " + targetId + " <số_phiên_bản>`",
        ].join("\n"),
      );
      return;
    }

    if (sub === "rollback") {
      const targetId = tokens[1]?.trim();
      const ver = Number(tokens[2]);
      if (!targetId || !Number.isInteger(ver) || ver < 1) {
        await sendLongReply(ctx, "⚠️ Cú pháp: /brain rollback <mã_tài_sản> <số_phiên_bản>");
        return;
      }
      const targetScope: number | "vault" = targetId.startsWith("vlt_") ? "vault" : chatId;
      if (targetScope === "vault" && role !== "owner") {
        await sendLongReply(ctx, "🔒 Chỉ Chủ bot (Owner) mới được rollback tài sản trong Global Vault.");
        return;
      }
      const restored = cognitiveStore.rollbackAssetVersion(targetScope, targetId, ver, getDisplayName(ctx));
      if (!restored) {
        await sendLongReply(ctx, `❌ Không tìm thấy snapshot v${ver} cho tài sản "${targetId}".`);
        return;
      }
      if (cognitiveCompiler) {
        await cognitiveCompiler.embedAssetDualAspects(targetScope, restored).catch(() => undefined);
      }
      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:brain_rollback",
        target: `${targetId}:v${ver}->v${restored.version}`,
        status: "allowed",
      });
      await sendLongReply(
        ctx,
        `⏪ Đã khôi phục an toàn [${restored.id}] về nội dung v${ver} (ghi nhận thành v${restored.version}, giữ nguyên lịch sử audit).`,
      );
      return;
    }

    if (sub === "nominees") {
      const nominees = cognitiveStore.listVaultNominationCandidates(chatId, 6);
      if (nominees.length === 0) {
        await sendLongReply(
          ctx,
          "🌍 Hiện chưa có tài sản nhóm nào đủ chuẩn đề cử tự động lên Global Vault (cần `helped >= 2` và `regressed = 0`).",
        );
        return;
      }
      await sendLongReply(
        ctx,
        `🌍 Danh sách ${nominees.length} tài sản đã kiểm chứng, sẵn sàng đề cử lên Global Vault (tự động khử danh tính & tên riêng nội bộ):`,
      );
      for (const a of nominees) {
        const card = `⭐ [${a.id}] (${a.assetType} v${a.version} | fit=${a.fitnessScore} | +${a.helpedCount}/-0)\n• ${a.title}\n• ${a.coreMechanism.slice(0, 200)}`;
        if (role === "owner") {
          const kb = new InlineKeyboard().text("🌍 Duyệt lên Global Vault", `br:vlt:${a.id}`);
          await ctx.reply(card, { reply_markup: kb }).catch(() => undefined);
        } else {
          await ctx.reply(card).catch(() => undefined);
        }
      }
      return;
    }

    if (sub === "mine") {
      if (!cognitiveCompiler || !memoryDb) {
        await sendLongReply(ctx, "⚠️ Bộ khai thác thụ động (Sleep-Time Miner) chưa được cấu hình.");
        return;
      }
      const res = await cognitiveCompiler.mineGroupPassiveSources(chatId, {
        memoryDb,
        sinceDays: 14,
        maxNewAssets: 3,
      });
      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:brain_mine",
        status: "allowed",
        detail: `signals=${res.scannedSignals} decisions=${res.scannedDecisions} created=${res.created} enriched=${res.enriched} conflicts=${res.contradictionsLinked}`,
      });
      await sendLongReply(
        ctx,
        `⛏️ Đã hoàn tất khai thác tri thức thụ động (14 ngày gần nhất):\n• Quét: ${res.scannedSignals} tin hiệu chuyên môn + ${res.scannedDecisions} quyết định nhóm\n• Tạo mới (candidate): +${res.created} | Làm giàu: +${res.enriched} | Liên kết xung đột: ${res.contradictionsLinked}`,
      );
      return;
    }

    if (sub === "migrate") {
      const res = cognitiveStore.migrateLegacyKnowledgeItems(chatId);
      let embedded = 0;
      if (embedder) {
        const assets = cognitiveStore.listAssets(chatId, { limit: 50 });
        for (const a of assets) {
          const ok = await embedCognitiveAssetAllAspects(cognitiveStore, embedder, chatId, a);
          if (ok) embedded += 1;
        }
      }
      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:brain_migrate",
        status: "allowed",
        detail: `scanned=${res.scanned} migrated=${res.migrated} enriched=${res.enriched} embedded=${embedded}`,
      });
      await sendLongReply(
        ctx,
        `🔄 Đã chuyển hóa kho KB cũ sang Cognitive Assets v13:\n• Quét KB cũ: ${res.scanned}\n• Tạo tài sản mới: ${res.migrated}\n• Làm giàu tài sản đã có: ${res.enriched}\n• Đã nhúng vector 384d: ${embedded}`,
      );
      return;
    }

    if (sub === "prune") {
      const res = cognitiveStore.runEvolutionaryPrune(chatId);
      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:brain_prune",
        status: "allowed",
        detail: `pruned=${res.prunedCount}`,
      });
      await sendLongReply(
        ctx,
        res.prunedCount > 0
          ? `🧹 Chọn lọc tự nhiên đã đào thải ${res.prunedCount} tài sản cũ/kém hiệu quả: ${res.prunedIds.join(", ")}`
          : "✅ Toàn bộ tài sản hiện tại đều khỏe mạnh, không có tài sản nào cần đào thải.",
      );
      return;
    }

    if (sub === "export") {
      const fmt = (tokens[1] ?? "md").toLowerCase();
      const targetId = tokens[2]?.trim();
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);

      if (fmt === "skill") {
        const asset = targetId
          ? cognitiveStore.findAssetAcrossScopes(chatId, targetId)
          : cognitiveStore.listAssets(chatId, { limit: 1 })[0] ??
            cognitiveStore.listAssets("vault", { limit: 1 })[0];
        if (!asset) {
          await sendLongReply(ctx, "❌ Chưa có tài sản tri thức nào để xuất SKILL.md.");
          return;
        }
        const content = cognitiveStore.exportAssetAsSkillMd(asset);
        const relPath = `outputs/skill-${asset.id}-${stamp}.md`;
        const absPath = await sandbox.writeTextFile(relPath, content);
        await ctx.replyWithDocument(new InputFile(absPath, `SKILL-${asset.id}.md`), {
          caption: `📦 Xuất Agent SKILL.md cho tài sản [${asset.id}] "${asset.title}" (v${asset.version}).`,
        });
        return;
      }

      const assets = targetId
        ? [cognitiveStore.findAssetAcrossScopes(chatId, targetId)].filter(
            (x): x is NonNullable<typeof x> => x !== null,
          )
        : [
            ...cognitiveStore.listAssets(chatId, { limit: 30 }),
            ...cognitiveStore.listAssets("vault", { limit: 20 }),
          ];
      if (assets.length === 0) {
        await sendLongReply(ctx, "❌ Chưa có tài sản tri thức nào để xuất.");
        return;
      }

      if (fmt === "json") {
        const relPath = `outputs/brain-export-${stamp}.json`;
        const absPath = await sandbox.writeTextFile(relPath, JSON.stringify(assets, null, 2));
        await ctx.replyWithDocument(new InputFile(absPath, `knowledge-assets-${stamp}.json`), {
          caption: `📦 Đã xuất ${assets.length} tài sản tri thức dạng JSON có cấu trúc.`,
        });
        return;
      }

      const md = cognitiveStore.exportAssetsAsMarkdown(chatId, assets);
      const relPath = `outputs/brain-export-${stamp}.md`;
      const absPath = await sandbox.writeTextFile(relPath, md);
      await ctx.replyWithDocument(new InputFile(absPath, `knowledge-assets-${stamp}.md`), {
        caption: `📦 Đã xuất ${assets.length} tài sản tri thức dạng Obsidian Markdown (kèm [[wikilinks]]).`,
      });
      return;
    }

    await sendLongReply(
      ctx,
      "🧬 Cách dùng /brain: /brain | /brain list [loại|vault] | /brain show <id> | /brain versions <id> | /brain rollback <id> <v> | /brain nominees | /brain mine | /brain export [md|json|skill] [id] | /brain migrate | /brain prune",
    );
  });

  // Inline Keyboard Governance Callbacks (Admin/Owner only)
  bot.callbackQuery(/^br:(vlt|ver|ext):([a-zA-Z0-9_-]+)$/, async (ctx) => {
    const chat = ctx.chat;
    const from = ctx.from;
    const match = ctx.match;
    if (!chat || !from || !match) {
      await ctx.answerCallbackQuery({ text: "Không hợp lệ.", show_alert: true }).catch(() => undefined);
      return;
    }
    const op = match[1]!;
    const assetId = match[2]!;
    const role = await resolveRoleOrNotify(ctx, true, `brain:${op}`);
    if (!role) {
      await ctx.answerCallbackQuery({
        text: "⛔ Chỉ Admin nhóm hoặc Chủ bot mới có quyền quản trị tài sản tri thức!",
        show_alert: true,
      }).catch(() => undefined);
      return;
    }

    const reviewer = getDisplayName(ctx);

    if (op === "vlt") {
      if (role !== "owner") {
        await ctx.answerCallbackQuery({
          text: "🔒 Chỉ Chủ bot (Owner) mới được duyệt thăng hạng tài sản lên Global Vault liên nhóm!",
          show_alert: true,
        }).catch(() => undefined);
        return;
      }
      const entityTerms = collectGroupEntityTerms(chat.id);
      const promoted = cognitiveStore.promoteToGlobalVault(chat.id, assetId, reviewer, entityTerms);
      if (!promoted) {
        await ctx.answerCallbackQuery({ text: "Không tìm thấy tài sản.", show_alert: true }).catch(() => undefined);
        return;
      }
      await audit.log({
        chatId: chat.id,
        userId: from.id,
        ...(from.username ? { username: from.username } : {}),
        role,
        action: "brain:promote_vault",
        target: `${assetId}->${promoted.id}`,
        status: "allowed",
      });
      await ctx.answerCallbackQuery({ text: "🌍 Đã khử danh tính & đưa lên Global Vault!" }).catch(() => undefined);
      await ctx
        .editMessageText(
          `🌍 ${reviewer} đã duyệt tài sản [${assetId}] → Global Vault [${promoted.id}] (đã khử danh tính & PII, sẵn sàng tái sử dụng ở mọi nhóm/DM)!`,
        )
        .catch(() => undefined);
      return;
    }

    if (op === "ver") {
      const updated = cognitiveStore.setLifecycle(chat.id, assetId, "verified");
      if (!updated) {
        await ctx.answerCallbackQuery({ text: "Không tìm thấy tài sản.", show_alert: true }).catch(() => undefined);
        return;
      }
      await ctx.answerCallbackQuery({ text: "✅ Đã xác nhận Verified!" }).catch(() => undefined);
      await ctx
        .editMessageText(`✅ ${reviewer} đã xác nhận tài sản [${updated.id}] "${updated.title}" lên trạng thái VERIFIED.`)
        .catch(() => undefined);
      return;
    }

    const retired = cognitiveStore.setLifecycle(chat.id, assetId, "extinct");
    if (!retired) {
      await ctx.answerCallbackQuery({ text: "Không tìm thấy tài sản.", show_alert: true }).catch(() => undefined);
      return;
    }
    await ctx.answerCallbackQuery({ text: "☠️ Đã đào thải tài sản!" }).catch(() => undefined);
    await ctx
      .editMessageText(`☠️ ${reviewer} đã đào thải (extinct) tài sản [${retired.id}] "${retired.title}".`)
      .catch(() => undefined);
  });
}
