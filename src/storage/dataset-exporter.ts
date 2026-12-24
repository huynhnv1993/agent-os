import type { SandboxFs } from "../security/sandbox-fs.js";
import type {
  GroupDecision,
  GroupMemoryDb,
  InteractionRecord,
  KnowledgeItem,
  MemberInsightProfile,
} from "./group-memory-db.js";

export type ExportScope = "qa" | "kb" | "profiles" | "decisions" | "all";
export type ExportFormat = "jsonl" | "md" | "csv";

export interface ExportResult {
  relativePath: string;
  bytes: number;
  recordCount: number;
  scope: ExportScope;
  format: ExportFormat;
}

function csvCell(value: unknown): string {
  const str = String(value ?? "").replace(/\r\n/g, "\n");
  if (/[",\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function timestampSlug(): string {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function safeChatSlug(chatId: number): string {
  return String(chatId).replace("-", "m");
}

function formatInteractionsMarkdown(items: InteractionRecord[]): string {
  if (items.length === 0) return "_Chưa có tương tác nào._\n";
  return items
    .map((r) => {
      const ts = r.createdAt.replace("T", " ").slice(0, 16);
      const tools = r.tools.length > 0 ? ` | Tools: \`${r.tools.join(", ")}\`` : "";
      if (r.kind === "qa") {
        return `### [${ts}] ${r.speaker} (Q&A${tools})\n- **Hỏi:** ${r.question}\n- **Đáp:** ${r.answer}\n`;
      }
      return `- [${ts}] **${r.speaker}** *(signal=${r.signalScore})*: ${r.question}`;
    })
    .join("\n");
}

function formatKnowledgeMarkdown(items: KnowledgeItem[]): string {
  if (items.length === 0) return "_Chưa có tri thức chưng cất nào._\n";
  return items
    .map(
      (k) =>
        `### [${k.topic}] (confidence=${k.confidence}, validFrom=${k.validFrom})\n- **Mẫu câu hỏi:** ${k.questionPattern}\n- **Trả lời chưng cất:** ${k.distilledAnswer}\n`,
    )
    .join("\n");
}

function formatDecisionsMarkdown(items: GroupDecision[]): string {
  if (items.length === 0) return "_Chưa có quyết định / cam kết nào._\n";
  return items
    .map(
      (d) =>
        `- [${d.status.toUpperCase()}] **${d.id}** (${d.kind}, phụ trách: ${d.ownerName}${d.dueHint ? `, hạn: ${d.dueHint}` : ""}): ${d.summary}`,
    )
    .join("\n");
}

function formatProfilesMarkdown(profiles: MemberInsightProfile[]): string {
  if (profiles.length === 0) return "_Chưa có hồ sơ thành viên nào._\n";
  return profiles
    .map((p) => {
      const activeFacts = p.temporalFacts
        .filter((f) => f.status === "active")
        .map((f) => `  - ${f.fact} *(từ ${f.validFrom}, độ tin cậy ${f.confidence})*`)
        .join("\n");
      const highlights = p.qaHighlights
        .map((h) => `  - [${h.date}] **${h.topic}**: ${h.insight}`)
        .join("\n");
      return [
        `### ${p.displayName} (ID: \`${p.userId}\`)`,
        `- **Phong cách:** ${p.communicationStyle.tone} | **Độ dài:** ${p.communicationStyle.preferredLength} | **Xưng hô:** ${p.communicationStyle.addressing}`,
        p.communicationStyle.habits.length > 0
          ? `- **Thói quen:** ${p.communicationStyle.habits.join("; ")}`
          : null,
        p.interests.length > 0 ? `- **Quan tâm:** ${p.interests.join(", ")}` : null,
        `- **Thống kê:** ${p.stats.totalQa} Q&A, ${p.stats.totalSignals} tin nhắn tín hiệu${p.stats.topTools.length > 0 ? `, top tools: ${p.stats.topTools.join(", ")}` : ""}`,
        activeFacts ? `- **Ghi nhận hiện hành:**\n${activeFacts}` : null,
        highlights ? `- **Điểm nhấn Q&A:**\n${highlights}` : null,
        "",
      ]
        .filter((line): line is string => line !== null)
        .join("\n");
    })
    .join("\n");
}

/**
 * Exports clean, redacted, per-group datasets into `workspace/exports/`
 * in JSONL (RAG/fine-tuning ready), Markdown (human-readable report), or CSV (Excel/BI ready).
 */
export class DatasetExporter {
  private readonly sandbox: SandboxFs;
  private readonly memoryDb: GroupMemoryDb;

  constructor(sandbox: SandboxFs, memoryDb: GroupMemoryDb) {
    this.sandbox = sandbox;
    this.memoryDb = memoryDb;
  }

  public async exportDataset(
    chatId: number,
    scope: ExportScope,
    format: ExportFormat,
  ): Promise<ExportResult> {
    const interactions =
      scope === "qa" || scope === "all" ? this.memoryDb.listAllInteractions(chatId) : [];
    const knowledge =
      scope === "kb" || scope === "all" ? this.memoryDb.listAllKnowledge(chatId) : [];
    const profiles =
      scope === "profiles" || scope === "all" ? this.memoryDb.listAllMemberInsights(chatId) : [];
    const decisions =
      scope === "decisions" || scope === "all"
        ? this.memoryDb.listDecisions(chatId, { status: "all", limit: 100 })
        : [];

    let content = "";
    let recordCount = 0;

    if (format === "jsonl") {
      const lines: string[] = [];
      if (scope === "qa") {
        for (const r of interactions) lines.push(JSON.stringify(r));
      } else if (scope === "kb") {
        for (const k of knowledge) lines.push(JSON.stringify(k));
      } else if (scope === "profiles") {
        for (const p of profiles) lines.push(JSON.stringify(p));
      } else if (scope === "decisions") {
        for (const d of decisions) lines.push(JSON.stringify(d));
      } else {
        for (const p of profiles) lines.push(JSON.stringify({ type: "profile", data: p }));
        for (const k of knowledge) lines.push(JSON.stringify({ type: "knowledge", data: k }));
        for (const d of decisions) lines.push(JSON.stringify({ type: "decision", data: d }));
        for (const r of interactions) lines.push(JSON.stringify({ type: "interaction", data: r }));
      }
      recordCount = lines.length;
      content = lines.length > 0 ? `${lines.join("\n")}\n` : "";
    } else if (format === "md") {
      const sections: string[] = [
        `# Dataset Export — Nhóm \`${chatId}\` (${scope.toUpperCase()})`,
        `- Xuất lúc: ${new Date().toISOString()}`,
        "",
      ];
      if (scope === "profiles" || scope === "all") {
        sections.push("## 1. Hồ sơ thành viên (Member Insights)", "", formatProfilesMarkdown(profiles));
        recordCount += profiles.length;
      }
      if (scope === "kb" || scope === "all") {
        sections.push("## 2. Kho tri thức chưng cất (Knowledge Base)", "", formatKnowledgeMarkdown(knowledge));
        recordCount += knowledge.length;
      }
      if (scope === "decisions" || scope === "all") {
        sections.push("## 3. Quyết định & Cam kết của nhóm (Decisions)", "", formatDecisionsMarkdown(decisions));
        recordCount += decisions.length;
      }
      if (scope === "qa" || scope === "all") {
        sections.push("## 4. Dữ liệu Hỏi-Đáp & Tin nhắn tín hiệu", "", formatInteractionsMarkdown(interactions));
        recordCount += interactions.length;
      }
      content = `${sections.join("\n")}\n`;
    } else {
      // CSV with UTF-8 BOM so Windows Excel renders Vietnamese diacritics cleanly
      const rows: string[] = [];
      if (scope === "qa") {
        rows.push("id,created_at,user_id,speaker,kind,signal_score,tools,question,answer");
        for (const r of interactions) {
          rows.push(
            [
              csvCell(r.id),
              csvCell(r.createdAt),
              csvCell(r.userId),
              csvCell(r.speaker),
              csvCell(r.kind),
              csvCell(r.signalScore),
              csvCell(r.tools.join("|")),
              csvCell(r.question),
              csvCell(r.answer),
            ].join(","),
          );
        }
        recordCount = interactions.length;
      } else if (scope === "kb") {
        rows.push("id,valid_from,topic,confidence,source_user_id,question_pattern,distilled_answer");
        for (const k of knowledge) {
          rows.push(
            [
              csvCell(k.id),
              csvCell(k.validFrom),
              csvCell(k.topic),
              csvCell(k.confidence),
              csvCell(k.sourceUserId),
              csvCell(k.questionPattern),
              csvCell(k.distilledAnswer),
            ].join(","),
          );
        }
        recordCount = knowledge.length;
      } else if (scope === "profiles") {
        rows.push(
          "user_id,display_name,tone,preferred_length,addressing,interests,active_facts,total_qa,total_signals,top_tools,updated_at",
        );
        for (const p of profiles) {
          const activeFacts = p.temporalFacts
            .filter((f) => f.status === "active")
            .map((f) => f.fact)
            .join(" | ");
          rows.push(
            [
              csvCell(p.userId),
              csvCell(p.displayName),
              csvCell(p.communicationStyle.tone),
              csvCell(p.communicationStyle.preferredLength),
              csvCell(p.communicationStyle.addressing),
              csvCell(p.interests.join(" | ")),
              csvCell(activeFacts),
              csvCell(p.stats.totalQa),
              csvCell(p.stats.totalSignals),
              csvCell(p.stats.topTools.join(" | ")),
              csvCell(p.updatedAt),
            ].join(","),
          );
        }
        recordCount = profiles.length;
      } else if (scope === "decisions") {
        rows.push("id,kind,status,owner_name,due_hint,confidence,created_by,created_at,summary");
        for (const d of decisions) {
          rows.push(
            [
              csvCell(d.id),
              csvCell(d.kind),
              csvCell(d.status),
              csvCell(d.ownerName),
              csvCell(d.dueHint ?? ""),
              csvCell(d.confidence),
              csvCell(d.createdBy),
              csvCell(d.createdAt),
              csvCell(d.summary),
            ].join(","),
          );
        }
        recordCount = decisions.length;
      } else {
        rows.push("record_type,id,timestamp,author_or_topic,primary_text,secondary_text");
        for (const p of profiles) {
          rows.push(
            [
              "profile",
              csvCell(p.userId),
              csvCell(p.updatedAt),
              csvCell(p.displayName),
              csvCell(`${p.communicationStyle.tone} | ${p.interests.join(", ")}`),
              csvCell(p.temporalFacts.filter((f) => f.status === "active").map((f) => f.fact).join("; ")),
            ].join(","),
          );
        }
        for (const k of knowledge) {
          rows.push(
            [
              "knowledge",
              csvCell(k.id),
              csvCell(k.validFrom),
              csvCell(k.topic),
              csvCell(k.questionPattern),
              csvCell(k.distilledAnswer),
            ].join(","),
          );
        }
        for (const d of decisions) {
          rows.push(
            [
              "decision",
              csvCell(d.id),
              csvCell(d.createdAt),
              csvCell(`${d.kind}:${d.status} (${d.ownerName})`),
              csvCell(d.summary),
              csvCell(d.dueHint ?? ""),
            ].join(","),
          );
        }
        for (const r of interactions) {
          rows.push(
            [
              r.kind,
              csvCell(r.id),
              csvCell(r.createdAt),
              csvCell(r.speaker),
              csvCell(r.question),
              csvCell(r.answer),
            ].join(","),
          );
        }
        recordCount = profiles.length + knowledge.length + decisions.length + interactions.length;
      }
      content = `\uFEFF${rows.join("\n")}\n`;
    }

    const relativePath = `.bot/groups/${safeChatSlug(chatId)}/exports/${scope}-${timestampSlug()}.${format}`;
    await this.sandbox.writeTextFile(relativePath, content);

    return {
      relativePath,
      bytes: Buffer.byteLength(content, "utf8"),
      recordCount,
      scope,
      format,
    };
  }
}
