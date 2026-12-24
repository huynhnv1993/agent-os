import type { Bot, Context } from "grammy";
import type { TextEmbedder } from "../ai/local-embedder.js";
import type { CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type {
  DynamicComputeMode,
  DynamicDomainRegistry,
  DynamicDomainScope,
  DynamicEvaluatorMode,
} from "../storage/domain-registry.js";

export interface DomainCommandsDeps {
  domainRegistry: DynamicDomainRegistry;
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

const VALID_COMPUTE_MODES = new Set<DynamicComputeMode>([
  "numeric_series",
  "number_pool",
  "weighted_decision_matrix",
  "rule_decision_tree",
  "custom_metrics",
]);

/**
 * Registers `/domain` — Dynamic Domain Management (create/list/show/reports/delete)
 * so groups & Owner can define ANY new analytical domain with isolated storage at runtime!
 */
export function registerDomainCommands(bot: Bot, deps: DomainCommandsDeps): void {
  const { domainRegistry, embedder, audit, resolveRoleOrNotify, sendLongReply, getDisplayName } = deps;

  bot.command("domain", async (ctx) => {
    const rawArg = (ctx.match ?? "").trim();
    const tokens = rawArg.split(/\s+/).filter(Boolean);
    const sub = (tokens[0] ?? "").toLowerCase();

    const isMutating = sub === "create" || sub === "add" || sub === "delete" || sub === "del";
    const role = await resolveRoleOrNotify(ctx, isMutating, sub ? `/domain ${sub}` : "/domain");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;

    if (!sub || sub === "list") {
      const domains = domainRegistry.listDomains(chatId);
      const lines = [
        `🌐 Danh mục Lĩnh vực Động (${domains.length} domain — tự nối RAG 384d):`,
        "",
        ...domains.map(
          (d) =>
            `• \`${d.domainId}\` [${d.scope === "shared" ? "🌍 Kho chung" : "🔒 Riêng nhóm"} | ${d.computeMode} | eval=${d.evaluatorMode} | plugin=${d.collectorPlugin}]\n  ↳ ${d.title}`,
        ),
        "",
        "🔧 Lệnh quản trị:",
        "• /domain show <domain_id> — Xem schema, phương pháp & bẫy cần tránh",
        "• /domain reports <domain_id> — Xem lịch sử báo cáo phân tích gần nhất",
        "• /domain create <slug> <shared|private> <numeric_series|number_pool|custom_metrics> <Tiêu đề> — [Admin] Tạo kho domain mới",
        "• /domain delete <slug> — [Admin/Owner] Xóa domain",
      ];
      await sendLongReply(ctx, lines.join("\n"));
      return;
    }

    if (sub === "show") {
      const slug = tokens[1]?.trim().toLowerCase();
      if (!slug) {
        await sendLongReply(ctx, "⚠️ Cú pháp: /domain show <domain_id>");
        return;
      }
      const m = domainRegistry.getDomain(chatId, slug);
      if (!m) {
        await sendLongReply(ctx, `❌ Không tìm thấy lĩnh vực "${slug}". Xem danh sách bằng /domain list.`);
        return;
      }
      const series = domainRegistry.getSeries(chatId, m, "default", 5);
      const reports = domainRegistry.getRecentReports(chatId, m, undefined, 3);
      await sendLongReply(
        ctx,
        [
          `🌐 Lĩnh vực \`${m.domainId}\` (v${m.version}) — ${m.title}`,
          `• Phạm vi lưu trữ: ${m.scope === "shared" ? `Kho chung (.bot/domains/${m.domainId}.sqlite)` : "Kho riêng nhóm (memory.sqlite)"}`,
          `• Loại miền: ${m.domainClass} | Toán học: ${m.computeMode} | Chấm điểm: ${m.evaluatorMode} | Plugin: ${m.collectorPlugin}`,
          `• Mô tả: ${m.description}`,
          `• Từ khóa RAG: ${m.keywords.join(", ") || "(chưa có)"}`,
          `• Số kỳ gần nhất (entity=default): ${series.length} | Báo cáo phân tích đã lưu: ${reports.length}`,
          `• Phương pháp:\n${m.methodologyMd}`,
          ...(m.pitfalls.length > 0 ? [`• Bẫy cần tránh:\n  - ${m.pitfalls.join("\n  - ")}`] : []),
        ].join("\n"),
      );
      return;
    }

    if (sub === "reports") {
      const slug = tokens[1]?.trim().toLowerCase();
      if (!slug) {
        await sendLongReply(ctx, "⚠️ Cú pháp: /domain reports <domain_id>");
        return;
      }
      const m = domainRegistry.getDomain(chatId, slug);
      if (!m) {
        await sendLongReply(ctx, `❌ Không tìm thấy lĩnh vực "${slug}".`);
        return;
      }
      const reports = domainRegistry.getRecentReports(chatId, m, undefined, 6);
      if (reports.length === 0) {
        await sendLongReply(ctx, `📊 Lĩnh vực "${slug}" chưa có báo cáo phân tích nào được lưu.`);
        return;
      }
      await sendLongReply(
        ctx,
        [
          `📊 Lịch sử ${reports.length} báo cáo phân tích gần nhất của \`${m.domainId}\`:`,
          "",
          ...reports.map(
            (r) =>
              `• [${r.reportDate} | ${r.entityKey}] ${r.summary.slice(0, 220)}${r.deltaFromPrev ? `\n  ↳ Δ: ${r.deltaFromPrev}` : ""}`,
          ),
        ].join("\n"),
      );
      return;
    }

    if (sub === "create" || sub === "add") {
      const slug = tokens[1]?.trim().toLowerCase();
      const rawScope = (tokens[2] ?? "").toLowerCase();
      const rawMode = (tokens[3] ?? "").toLowerCase() as DynamicComputeMode;
      const title = tokens.slice(4).join(" ").trim();

      if (!slug || !title || !VALID_COMPUTE_MODES.has(rawMode)) {
        await sendLongReply(
          ctx,
          "⚠️ Cú pháp: /domain create <slug> <shared|private> <numeric_series|number_pool|custom_metrics> <Tiêu đề>\nVí dụ: /domain create api_latency private numeric_series Giám sát độ trễ API production",
        );
        return;
      }

      const scope: DynamicDomainScope = rawScope === "shared" && role === "owner" ? "shared" : "group_private";
      const evaluatorMode: DynamicEvaluatorMode =
        rawMode === "number_pool"
          ? "set_match"
          : rawMode === "custom_metrics"
            ? "exact_label"
            : "numeric_error";

      try {
        const created = domainRegistry.registerDomain(chatId, {
          domainId: slug,
          title,
          description: `Kho dữ liệu & phân tích động cho lĩnh vực ${title} (${slug}).`,
          keywords: [slug.replace(/_/g, " "), ...title.toLowerCase().split(/\s+/).filter((w) => w.length >= 3).slice(0, 8)],
          scope,
          domainClass: "signal_driven",
          computeMode: rawMode,
          evaluatorMode,
          collectorPlugin: "manual",
          createdBy: getDisplayName(ctx),
        });

        if (embedder) {
          const vec = await embedder
            .embed(`${created.domainId} ${created.title} ${created.description} ${created.keywords.join(" ")}`)
            .catch(() => null);
          if (vec) domainRegistry.saveDomainEmbedding(created, embedder.modelId, vec);
        }

        await audit.log({
          chatId,
          userId: ctx.from.id,
          ...(ctx.from.username ? { username: ctx.from.username } : {}),
          role,
          action: "cmd:domain_create",
          target: `${created.domainId}:${created.scope}`,
          status: "allowed",
        });

        await sendLongReply(
          ctx,
          `✅ Đã tạo kho lĩnh vực động \`${created.domainId}\` (${created.scope === "shared" ? "Kho chung .bot/domains/" : "Kho riêng nhóm"} | ${created.computeMode} | đã nối RAG 384d)!\n• Tiêu đề: ${created.title}`,
        );
      } catch (err) {
        await sendLongReply(ctx, `❌ Không thể tạo domain: ${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }

    if (sub === "delete" || sub === "del") {
      const slug = tokens[1]?.trim().toLowerCase();
      if (!slug) {
        await sendLongReply(ctx, "⚠️ Cú pháp: /domain delete <domain_id>");
        return;
      }
      const ok = domainRegistry.deleteDomain(chatId, slug, role === "owner");
      await sendLongReply(
        ctx,
        ok
          ? `🗑️ Đã xóa lĩnh vực "${slug}" khỏi danh mục.`
          : `❌ Không thể xóa "${slug}" (không tồn tại hoặc cần quyền Owner với domain dùng chung).`,
      );
      return;
    }

    await sendLongReply(ctx, "🌐 Cách dùng /domain: /domain list | show <id> | reports <id> | create ... | delete <id>");
  });
}
