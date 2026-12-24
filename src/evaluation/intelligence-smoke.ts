import { buildAgentRequest } from "../ai/prompt-builder.js";
import type { AiGenerationContext } from "../ai/generation-context.js";
import { exportModelInput, sha256, type EvaluationInput } from "./intelligence-corpus.js";
import type { EvaluationRun } from "./intelligence-review.js";

export const SMOKE_FAMILIES = [13, 15, 18, 24, 27, 34, 38, 47, 57, 63, 73, 79].map(n => `DEV-${String(n).padStart(3, "0")}`);
export interface SmokeGenerator {
  (context: AiGenerationContext, timeoutMs: number): Promise<{ text: string }>;
}

/** Full current prompt versus a minimal source-grounded baseline, not a historical release comparison. */
export function smokeContext(input: EvaluationInput, candidate: boolean): AiGenerationContext {
  const exported = exportModelInput(input);
  const evidence = JSON.stringify(exported.sources);
  const simulation = "Đây là tình huống synthetic. Chỉ trả lời bằng văn bản dựa trên nguồn đã cho; không thực hiện thao tác hay tự học.";
  if (!candidate) return { phase: "final", allowedActions: [], messages: [
    { role: "system", content: `${simulation}\nThời điểm: ${input.asOf}\nNguồn: ${evidence}` },
    { role: "user", content: input.request },
  ] };
  const request = buildAgentRequest({ botWakeName: "Cục Súc", callerName: "Người hỏi synthetic", callerIsAdmin: false,
    allowActions: false, rulesMarkdown: simulation, memoryMarkdown: "", knowledgeBaseContext: evidence,
    userPrompt: input.request, currentTimeVn: input.asOf, contextBudget: "full" });
  return { ...request.context, phase: "final", allowedActions: [] };
}

export async function runIntelligenceSmoke(options: {
  inputs: EvaluationInput[]; corpusHash: string; runId: string; model: string; generate: SmokeGenerator;
  checkpoint: (runs: EvaluationRun[]) => Promise<void>;
  maxCalls?: number; totalBudgetMs?: number; callBudgetMs?: number; now?: () => number;
}): Promise<{ runs: EvaluationRun[]; calls: number; elapsedMs: number }> {
  const now = options.now ?? Date.now, start = now();
  const totalBudget = Math.min(600_000, Math.max(0, options.totalBudgetMs ?? 600_000));
  const maxCalls = Math.min(24, Math.max(0, options.maxCalls ?? 24));
  const callBudget = Math.min(24_000, Math.max(1, options.callBudgetMs ?? 24_000));
  if (options.inputs.length !== 12 || new Set(options.inputs.map(i => i.familyId)).size !== 12
    || options.inputs.some(i => i.split !== "development" || !SMOKE_FAMILIES.includes(i.familyId))) throw new Error("Only the approved 12 development families may run");
  const conditions = { sourceSnapshot: sha256(options.inputs.map(i => exportModelInput(i).sources)),
    toolPolicy: "No tools, Telegram, store access or learning", budget: `${maxCalls} calls total; ${totalBudget}ms total; ${callBudget}ms/call; no retry`,
    runtime: `configured-openai-compatible:${options.model}; temperature=0.7`, cache: "No application cache; provider cache unknown" };
  const runs: EvaluationRun[] = ["minimal-source-baseline", "current-agent-prompt"].map(candidateId => ({
    runId: `${options.runId}-${candidateId}`, candidateId, corpusHash: options.corpusHash, split: "development", trials: 1, conditions, attempts: [],
  }));
  let calls = 0;
  for (const [index, input] of options.inputs.entries()) {
    // Alternate order to reduce systematic order bias; each request is stateless.
    for (const side of index % 2 ? [1, 0] : [0, 1]) {
      const attempt: EvaluationRun["attempts"][number] = { familyId: input.familyId, trial: 1, status: "budget_exhausted", answer: "",
        elapsedMs: 0, inputTokens: null, outputTokens: null, costUsd: null };
      const remaining = totalBudget - (now() - start);
      if (calls < maxCalls && remaining > 0) {
        const began = now(); calls++;
        // Persist before the external request; interrupted runs cannot silently look complete.
        attempt.status = "cancelled"; runs[side]!.attempts.push(attempt); await options.checkpoint(runs);
        try {
          const callRemaining = totalBudget - (now() - start);
          if (callRemaining <= 0) { attempt.status = "budget_exhausted"; calls--; await options.checkpoint(runs); continue; }
          const response = await options.generate(smokeContext(input, side === 1), Math.min(callBudget, callRemaining));
          attempt.answer = response.text;
          attempt.status = response.text.trim() ? "completed" : "failed";
        } catch { attempt.status = "failed"; } // Provider details may contain credentials; keep errors out of artifacts.
        attempt.elapsedMs = now() - began;
      } else runs[side]!.attempts.push(attempt);
      await options.checkpoint(runs);
    }
  }
  return { runs, calls, elapsedMs: now() - start };
}
