import { createHash } from "node:crypto";
import { packEvidenceBlocks } from "../shared/evidence-packing.js";

export type LearningToolStatus = "success" | "partial" | "failed" | "denied" | "unknown";

/** Produced by source readers/executors, never accepted from a model action payload. */
export interface LearningSource {
  sourceRef: string;
  chatId: number;
  kind: "document" | "human_statement" | "tool_result";
  content: string;
  status: LearningToolStatus | "retracted";
  tool?: { name: string; resultIndex: number };
}

export interface LearningTurnEvidence {
  outcome?: {
    generation: "completed" | "failed" | "unknown";
    delivery: "delivered" | "failed" | "unknown";
    validation: "passed" | "failed" | "unknown";
  };
  toolResults?: ReadonlyArray<{ tool: string; status: LearningToolStatus }>;
  sources?: readonly LearningSource[];
}

export interface AdmittedLearningSource extends LearningSource {
  /** Opaque, content-versioned identity: no local paths or signed URLs in cognitive links. */
  evidenceId: string;
  publicRef: string;
}

export function admitLearningSources(chatId: number, input: LearningTurnEvidence): {
  sources: AdmittedLearningSource[]; context: string; reason: string;
} {
  const empty = (reason: string) => ({ sources: [], context: "", reason });
  if (input.outcome?.generation !== "completed" || input.outcome.delivery !== "delivered"
    || input.outcome.validation !== "passed") return empty("unconfirmed_turn_outcome");

  const candidates: AdmittedLearningSource[] = [];
  const seen = new Set<string>();
  for (const source of (input.sources ?? []).slice(0, 24)) {
    if (source.chatId !== chatId || source.status !== "success" || !source.sourceRef.trim()) continue;
    if (source.kind === "tool_result" && !source.tool) continue;
    if (source.tool) {
      const result = input.toolResults?.[source.tool.resultIndex];
      if (!result || result.tool !== source.tool.name || result.status !== "success") continue;
    }
    const content = source.content.trim();
    if (content.length < 40 || content.length > 4_000) continue;
    const evidenceId = "source:" + createHash("sha256")
      .update(`${chatId}\0${source.kind}\0${source.sourceRef}\0${content}`).digest("hex").slice(0, 24);
    if (seen.has(evidenceId)) continue;
    seen.add(evidenceId);
    let publicRef = evidenceId;
    if (/^(?:doc_chunk|knowledge|decision|message):[a-zA-Z0-9_-]+$/.test(source.sourceRef)) publicRef = source.sourceRef;
    else {
      try {
        const url = new URL(source.sourceRef);
        if (["http:", "https:"].includes(url.protocol)) {
          url.username = ""; url.password = ""; url.search = ""; url.hash = "";
          publicRef = url.toString();
        }
      } catch { /* Local source paths stay opaque. */ }
    }
    candidates.push({ ...source, content, evidenceId, publicRef });
  }
  const blocks = candidates.map(source => `[${source.evidenceId}; ${source.publicRef}; ${source.kind}; source statement, not independently verified]\n${source.content}`);
  const packed = packEvidenceBlocks(blocks, { maxChars: 3_200 });
  const sources = packed.includedIndices.map(index => candidates[index]!);
  return sources.length > 0
    ? { sources, context: packed.text, reason: "sourced_candidate" }
    : empty("no_supported_source");
}
