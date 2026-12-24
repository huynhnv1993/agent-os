import type { Bot, Context } from "grammy";
import type { CausalSelfImprovementEngine } from "../ai/causal-engine.js";
import type { CallerRole } from "../security/admin-guard.js";
import type { AuditLogger } from "../security/audit-logger.js";
import type { CausalLearningDb } from "../storage/causal-learning-db.js";

export interface DiagnoseCommandsDeps {
  causalDb: CausalLearningDb;
  causalEngine: CausalSelfImprovementEngine;
  audit: AuditLogger;
  resolveRoleOrNotify: (
    ctx: Context,
    requireAdmin: boolean,
    actionName: string,
  ) => Promise<CallerRole | null>;
  sendLongReply: (ctx: Context, text: string) => Promise<void>;
}

/**
 * Registers `/diagnose` — Deep Causal Self-Improvement Inspection & Regression Replay (Admin/Owner).
 */
export function registerDiagnoseCommands(bot: Bot, deps: DiagnoseCommandsDeps): void {
  const { causalDb, causalEngine, audit, resolveRoleOrNotify, sendLongReply } = deps;

  bot.command("diagnose", async (ctx) => {
    const role = await resolveRoleOrNotify(ctx, true, "/diagnose");
    if (!role || !ctx.chat || !ctx.from) return;

    const chatId = ctx.chat.id;
    const sub = ((ctx.match ?? "").trim().split(/\s+/)[0] ?? "").toLowerCase();

    if (sub === "traces") {
      const traces = causalDb.listRecentTraces(chatId, 8);
      if (traces.length === 0) {
        await sendLongReply(ctx, "📦 Chưa có hộp đen thực thi (`turn_traces`) nào trong nhóm này.");
        return;
      }
      await sendLongReply(
        ctx,
        [
          `📦 ${traces.length} hộp đen lượt xử lý gần nhất:`,
          "",
          ...traces.map(
            (t) =>
              `• [${t.id}] ${t.speaker} (${t.latencyMs}ms | domain=${t.domain ?? "-"})\n  Prompt: "${t.prompt.slice(0, 90)}"\n  Tools: [${t.toolsExecuted.join(", ") || "none"}] | Assets: [${t.cognitiveAssetIds.join(", ") || "none"}]`,
          ),
        ].join("\n"),
      );
      return;
    }

    if (sub === "preconditions" || sub === "rules") {
      const pre = causalDb.listActivePreconditions(chatId);
      if (pre.length === 0) {
        await sendLongReply(ctx, "🛡️ Chưa có luật tiên quyết (Tool Pre-Conditions) nào được sinh ra từ lỗi bỏ sót công cụ.");
        return;
      }
      await sendLongReply(
        ctx,
        [
          `🛡️ ${pre.length} Luật tiên quyết Double-Loop đang hoạt động:`,
          "",
          ...pre.map(
            (p) =>
              `• [${p.id}] (${p.domain}) ép gọi \`${p.requiredTool}\` khi khớp [${p.keywords.join(", ")}] (đã chặn ${p.triggeredCount} lần)\n  ↳ ${p.rationale}`,
          ),
        ].join("\n"),
      );
      return;
    }

    if (sub === "replay") {
      const report = causalEngine.runRegressionReplay(chatId);
      await audit.log({
        chatId,
        userId: ctx.from.id,
        ...(ctx.from.username ? { username: ctx.from.username } : {}),
        role,
        action: "cmd:diagnose_replay",
        status: "allowed",
        detail: `passed=${report.passed}/${report.total}`,
      });
      if (report.total === 0) {
        await sendLongReply(ctx, "🧪 Chưa có ca test hồi quy (`regression_cases`) nào được đóng băng trong nhóm này.");
        return;
      }
      await sendLongReply(
        ctx,
        [
          `🧪 Kết quả Regression Replay (${report.passed}/${report.total} PASS | ${report.failed} FAIL):`,
          "",
          ...report.details.slice(0, 12).map((d) => `${d.passed ? "✅" : "❌"} [${d.id}] ${d.reason}`),
        ].join("\n"),
      );
      return;
    }

    // Default `/diagnose` or `/diagnose clusters`: summary + top causal failure clusters
    const clusters = causalDb.listFailureClusters(chatId, 8);
    const preconds = causalDb.listActivePreconditions(chatId);
    const regCases = causalDb.listRegressionCases(chatId, 30);
    const recentTraces = causalDb.listRecentTraces(chatId, 5);

    const lines = [
      `🔬 Deep Causal Self-Improvement Engine (v14):`,
      `• Hộp đen lượt gần nhất: ${recentTraces.length} | Cụm nguyên nhân lỗi: ${clusters.length}`,
      `• Luật tiên quyết (Pre-Conditions): ${preconds.length} | Ca test hồi quy đóng băng: ${regCases.length}`,
      "",
      ...(clusters.length > 0
        ? [
            "🎯 Top cụm nguyên nhân gốc (Causal Failure Clusters):",
            ...clusters.map(
              (c) =>
                `• [${c.faultStage} | ${c.epistemicType}] domain=${c.domain} (${c.occurrences} lần)\n  ↳ Fix phản chứng: ${c.latestFix.slice(0, 150)}`,
            ),
            "",
          ]
        : ["✅ Chưa ghi nhận cụm lỗi nhân quả nào trong nhóm này.", ""]),
      "🔧 Lệnh soi chi tiết: /diagnose traces | /diagnose preconditions | /diagnose replay",
    ];
    await sendLongReply(ctx, lines.join("\n"));
  });
}
