import type { Bot, Context } from "grammy";
import type { CliModelProvider } from "../ai/cli-provider.js";
import type { CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { MetricsStore } from "../security/metrics-store.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { GroupHistorySearch } from "../storage/history-search.js";
import type { KnowledgeStore } from "../storage/knowledge-store.js";
import { formatVnd, type GroupLedgerStore } from "../storage/ledger-store.js";
import { searchWeb } from "../tools/web-fetcher.js";

export interface WorkspaceAdminCommandsDeps {
  sandbox: SandboxFs;
  store: KnowledgeStore;
  audit: AuditLogger;
  historySearch: GroupHistorySearch;
  ledgerStore: GroupLedgerStore;
  metricsStore: MetricsStore;
  aiProvider: CliModelProvider & { readonly hasOverride?: boolean };
  resolveRoleOrNotify: (ctx: Context, requireAdmin: boolean, commandName: string) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string) => Promise<void>;
  getDisplayName: (ctx: Context) => string;
  enqueueChatTask: (chatId: number, task: () => Promise<void>) => Promise<void>;
}

function isGroupChat(chatType: string | undefined): boolean {
  return chatType === "group" || chatType === "supergroup";
}

function isAdminOrOwner(role: CallerRole): boolean {
  return role === "owner" || role === "admin";
}

/**
 * Modular registration of sandbox filesystem commands (`/ls`, `/read`, `/write`, `/mkdir`)
 * and group utility/admin commands (`/poll`, `/search`, `/find`, `/metrics`, `/model`, `/bill`)
 * extracted cleanly from `commands.ts` (ADR-11.5).
 */
export function registerWorkspaceAdminCommands(bot: Bot, deps: WorkspaceAdminCommandsDeps): void {
  const {
    sandbox,
    store,
    audit,
    historySearch,
    ledgerStore,
    metricsStore,
    aiProvider,
    resolveRoleOrNotify,
    sendLongReply,
    getDisplayName,
    enqueueChatTask,
  } = deps;

  // === Folder Sandbox Commands (Admin/Owner Only) ===
  bot.command("ls", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/ls");
    if (!role || !ctx.chat || !ctx.from) return;

    const rel = ctx.match.trim() || ".";
    const allowInternal = role === "owner" && !isGroupChat(ctx.chat.type);
    try {
      if (!allowInternal) {
        await sandbox.assertNotInternalPath(rel);
      }
      const entries = await sandbox.listDir(rel, { excludeInternal: !allowInternal });
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:ls",
        target: rel,
        status: "allowed",
      });
      if (entries.length === 0) {
        await sendLongReply(ctx, `📂 Thư mục "${rel}" đang trống.`);
        return;
      }
      const text = entries
        .map((e) => (e.type === "dir" ? `📁 ${e.name}/` : `📄 ${e.name} (${e.size} bytes)`))
        .join("\n");
      await sendLongReply(ctx, `📂 ${rel}:\n${text}`);
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /ls: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  bot.command("read", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/read");
    if (!role || !ctx.chat || !ctx.from) return;

    const rel = ctx.match.trim();
    if (!rel) {
      await sendLongReply(ctx, "Cách dùng: /read <đường_dẫn_trong_sandbox>");
      return;
    }
    const allowInternal = role === "owner" && !isGroupChat(ctx.chat.type);
    try {
      if (!allowInternal) {
        await sandbox.assertNotInternalPath(rel);
      }
      const content = await sandbox.readTextFile(rel);
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:read",
        target: rel,
        status: "allowed",
      });
      await sendLongReply(ctx, `📄 ${rel}:\n\n${content}`);
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /read: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  bot.command("write", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/write");
    if (!role || !ctx.chat || !ctx.from) return;

    const raw = ctx.match;
    const nlIndex = raw.indexOf("\n");
    if (nlIndex === -1) {
      await sendLongReply(
        ctx,
        "Cách dùng:\n/write <đường_dẫn>\n<nội dung file từ dòng thứ 2 trở đi>",
      );
      return;
    }

    const rel = raw.slice(0, nlIndex).trim();
    const content = raw.slice(nlIndex + 1);
    if (!rel) {
      await sendLongReply(ctx, "❌ Thiếu đường dẫn file ở dòng đầu tiên.");
      return;
    }

    const allowInternal = role === "owner" && !isGroupChat(ctx.chat.type);
    try {
      if (!allowInternal) {
        await sandbox.assertNotInternalPath(rel);
      }
      const saved = await sandbox.writeTextFile(rel, content);
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:write",
        target: saved,
        status: "allowed",
      });
      await sendLongReply(ctx, `💾 Đã ghi file "${saved}" (${Buffer.byteLength(content, "utf8")} bytes).`);
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /write: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  bot.command("mkdir", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/mkdir");
    if (!role || !ctx.chat || !ctx.from) return;

    const rel = ctx.match.trim();
    if (!rel) {
      await sendLongReply(ctx, "Cách dùng: /mkdir <tên_thư_mục>");
      return;
    }

    const allowInternal = role === "owner" && !isGroupChat(ctx.chat.type);
    try {
      if (!allowInternal) {
        await sandbox.assertNotInternalPath(rel);
      }
      const created = await sandbox.makeDir(rel);
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:mkdir",
        target: created,
        status: "allowed",
      });
      await sendLongReply(ctx, `📁 Đã tạo thư mục "${created}".`);
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /mkdir: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // === /poll <question> | <opt1> | <opt2> [...] ===
  bot.command("poll", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/poll");
    if (!role || !ctx.chat || !ctx.from) return;

    const parts = ctx.match
      .split("|")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length < 3) {
      await sendLongReply(
        ctx,
        "Cách dùng `/poll`: `/poll Trưa nay ăn gì? | Phở bò | Cơm tấm | Bún chả` (cần câu hỏi và ít nhất 2 lựa chọn cách nhau bằng `|`).",
      );
      return;
    }

    const question = parts[0]!.slice(0, 300);
    const options = parts.slice(1, 11).map((text) => ({ text: text.slice(0, 100) }));
    try {
      await ctx.api.sendPoll(ctx.chat.id, question, options, { is_anonymous: false });
      await audit.log({
        chatId: ctx.chat.id,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:poll",
        target: question.slice(0, 80),
        status: "allowed",
      });
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /poll: ${err instanceof Error ? err.message : String(err)}`);
    }
  });

  // === /search <query> — Live Internet Search ===
  bot.command("search", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/search");
    if (!role || !ctx.chat || !ctx.from) return;

    const query = ctx.match.trim();
    if (!query) {
      await sendLongReply(ctx, "Cách dùng: `/search <từ khóa cần tìm trên mạng>`");
      return;
    }

    const chatId = ctx.chat.id;
    const fromId = ctx.from.id;
    const fromUsername = ctx.from.username;
    void enqueueChatTask(chatId, async () => {
      try {
        const results = await searchWeb(query, 6);
        await audit.log({
          chatId,
          userId: fromId,
          ...(fromUsername ? { username: fromUsername } : {}),
          role,
          action: "cmd:search",
          target: query,
          status: "allowed",
          detail: `results=${results.length}`,
        });
        if (results.length === 0) {
          await sendLongReply(ctx, `🔎 Không tìm thấy kết quả web nào cho "${query}".`);
          return;
        }
        const lines = results.map(
          (r, i) => `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet.slice(0, 180)}` : ""}`,
        );
        await sendLongReply(ctx, `🌐 Kết quả tìm kiếm "${query}":\n\n${lines.join("\n\n")}`);
      } catch (err) {
        await sendLongReply(ctx, `❌ Lỗi /search: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  });

  // === /find <query> — Local Mini-RAG search across this group's transcripts & memory ===
  bot.command("find", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/find");
    if (!role || !ctx.chat) return;
    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /find dùng trong nhóm để tra cứu lại lịch sử chat & bộ nhớ nhóm.");
      return;
    }

    const query = ctx.match.trim();
    if (!query) {
      await sendLongReply(ctx, "Cách dùng: `/find <từ khóa>` (vd: `/find link`, `/find deadline`).");
      return;
    }

    const hits = await historySearch.search(ctx.chat.id, query, 8);
    if (hits.length === 0) {
      await sendLongReply(ctx, `🔎 Không tìm thấy tin nhắn nào trong lịch sử nhóm khớp "${query}".`);
      return;
    }

    const formatted = hits.map((h, i) => `${i + 1}. [${h.timestamp}] ${h.speaker}: ${h.text}`).join("\n");
    await sendLongReply(ctx, `🔎 Kết quả tìm kiếm "${query}" trong nhóm (${hits.length}):\n${formatted}`);
  });

  // === /metrics — Observability report ===
  bot.command("metrics", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, false, "/metrics");
    if (!role || !ctx.chat) return;
    const includeInfra = role === "owner" || (isAdminOrOwner(role) && !isGroupChat(ctx.chat.type));
    const report = metricsStore.formatReport(
      isGroupChat(ctx.chat.type) ? ctx.chat.id : undefined,
      includeInfra ? aiProvider.getActiveWorkerCount() : undefined,
      includeInfra,
    );
    await sendLongReply(ctx, report);
  });

  // === /model [agy | proxy] — View or select per-group primary chat model ===
  bot.command("model", async (ctx) => {
    const arg = ctx.match.trim().toLowerCase();
    const isMutating = arg === "agy" || arg === "proxy";
    const role = await resolveRoleOrNotify(ctx, isMutating, "/model");
    if (!role || !ctx.chat || !ctx.from) return;

    if (!isGroupChat(ctx.chat.type)) {
      await sendLongReply(ctx, "Lệnh /model dùng trong nhóm để chọn chế độ AI riêng cho từng nhóm.");
      return;
    }

    if (aiProvider.hasOverride) {
      await sendLongReply(ctx, "Nhóm đang dùng cấu hình model chung của chủ máy. Lựa chọn riêng của nhóm sẽ có hiệu lực khi chủ máy khôi phục cấu hình khởi động.");
      return;
    }
    if (!isMutating) {
      const current = await store.getGroupPreferredModel(ctx.chat.id);
      if (!isAdminOrOwner(role)) {
        await sendLongReply(
          ctx,
          `🧠 Chế độ AI hiện tại của nhóm này: ${current === "proxy" ? "Chế độ dự phòng (proxy)" : "Chế độ chuẩn (mặc định)"}.`,
        );
        return;
      }
      const failoverNote = aiProvider.hasFailoverProvider
        ? "BẬT (có tự động chuyển sang dự phòng khi quá tải)"
        : "TẮT";
      await ctx.reply(
        [
          `🧠 Chế độ AI của nhóm này: ${current === "proxy" ? "proxy (dự phòng)" : "agy (chính)"}`,
          `🛡️ Failover tự động: ${failoverNote}`,
          "Admin chọn nhanh bên dưới hoặc gõ /model agy | /model proxy:",
        ].join("\n"),
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: `${current === "agy" ? "✅ " : ""}AGY (Chính)`, callback_data: "cmd:model:agy" },
                { text: `${current === "proxy" ? "✅ " : ""}Proxy (Dự phòng)`, callback_data: "cmd:model:proxy" },
              ],
            ],
          },
        },
      );
      return;
    }

    if (arg === "proxy" && !aiProvider.hasFailoverProvider) {
      await sendLongReply(ctx, "❌ Chế độ model dự phòng hiện chưa được kích hoạt trên hệ thống.");
      return;
    }

    const updated = await store.setGroupPreferredModel(ctx.chat.id, arg as "agy" | "proxy", getDisplayName(ctx));
    await audit.log({
      chatId: ctx.chat.id,
      userId: ctx.from.id,
      ...(ctx.from.username ? { username: ctx.from.username } : {}),
      role,
      action: "cmd:model_set",
      target: updated,
      status: "allowed",
    });
    await sendLongReply(
      ctx,
      updated === "proxy"
        ? "⚡ Đã chuyển chế độ AI của nhóm này sang chế độ dự phòng (proxy)!"
        : "🧠 Đã chuyển chế độ AI của nhóm này về chế độ chuẩn (agy)!",
    );
  });

  // === /bill — Group Expense Splitter & Ledger ===
  bot.command("bill", async (ctx) => {
    const arg = ctx.match.trim();
    const isClear = arg.toLowerCase() === "clear confirm";
    const role = await resolveRoleOrNotify(ctx, isClear, "/bill");
    if (!role || !ctx.chat || !ctx.from) return;

    if (!arg || arg.toLowerCase() === "show") {
      await sendLongReply(ctx, await ledgerStore.formatSummary(ctx.chat.id));
      return;
    }

    if (isClear) {
      await ledgerStore.clearLedger(ctx.chat.id);
      await sendLongReply(ctx, "🧹 Đã chốt & xóa sạch sổ chi tiêu của nhóm này.");
      return;
    }

    const [leftRaw, rightRaw] = arg.split("|").map((s) => s.trim());
    const amountMatch = leftRaw?.match(/^(\d+(?:[.,]\d+)?)\s*(k|tr|trieu|triệu|m|đ|d|vnd)?\s+(.+)$/i);
    if (!amountMatch) {
      await sendLongReply(
        ctx,
        "Cách dùng `/bill`:\n• `/bill` — Xem sổ quỹ & công nợ nhóm\n• `/bill 450k Ăn trưa | @huynhnv135 @vuta19 @nhatnl`\n• `/bill clear confirm` — [Admin] Chốt sổ xóa nợ cũ",
      );
      return;
    }

    const numeric = Number(amountMatch[1]!.replace(",", "."));
    const unit = (amountMatch[2] ?? "").toLowerCase();
    const multiplier =
      unit === "k" ? 1_000 : unit === "tr" || unit === "trieu" || unit === "triệu" || unit === "m" ? 1_000_000 : 1;
    const amount = Math.round(numeric * multiplier);
    const title = amountMatch[3]!.trim();
    const payer = getDisplayName(ctx);
    const participants = rightRaw ? rightRaw.split(/[\s,;]+/).filter(Boolean) : [payer];

    try {
      const entry = await ledgerStore.addBill(ctx.chat.id, {
        title,
        amount,
        payer,
        participants,
      });
      await sendLongReply(
        ctx,
        `💰 Đã ghi bill [${entry.id}] "${entry.title}": ${formatVnd(entry.amount)} (${entry.payer} ứng, chia ${entry.participants.length} người = ${formatVnd(entry.perPerson)}/người).`,
      );
    } catch (err) {
      await sendLongReply(ctx, `❌ Lỗi /bill: ${err instanceof Error ? err.message : String(err)}`);
    }
  });
}
