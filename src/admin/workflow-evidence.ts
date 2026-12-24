import { z } from "zod";
import type { EgressSanitizer } from "../security/egress-sanitizer.js";
import { retrievalConfig, WorkflowError, type RetrievalConfig } from "../workflows/definition.js";
import type { ConsoleData } from "./console-data.js";

export const inspectSchema = z.object({
  op: z.literal("inspect"), group: z.string().max(80), query: z.string().trim().min(1).max(500),
  config: retrievalConfig,
}).strict();

/** Same ranking and character budget for a lookup, simulation, preview and live reply. */
export async function retrieveWorkflowSources(data: ConsoleData, scope: string, query: string,
  config: RetrievalConfig, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const result = signal
    ? await data.retrieval(scope, query, config, { signal })
    : await data.retrieval(scope, query, config);
  signal?.throwIfAborted();
  if (result.trace.some(step => step.status === "error")) {
    throw new WorkflowError(409, "Một nguồn tìm kiếm bị lỗi. Hãy kiểm tra kho dữ liệu rồi thử lại.");
  }
  return result;
}

/** Only for the requesting admin. Never append this projection to a trace, run or receipt. */
export function workflowEvidence(result: Awaited<ReturnType<typeof retrieveWorkflowSources>>,
  config: RetrievalConfig, sanitizer: EgressSanitizer) {
  const clean = (value: string) => sanitizer.sanitize(value, { stripInternalBotPaths: true });
  const entries = result.hits.map(hit => {
    const archived = "type" in hit;
    return {
      source: archived ? "archive" : "bot", type: archived ? hit.type : hit.targetType,
      label: clean(hit.label).slice(0, 160),
      date: archived ? hit.sources[0]?.date : hit.timestamp,
      messageIds: archived ? hit.sources.slice(0, 10).map(source => source.id) : [],
      included: hit.excerptChars > 0,
      excerpt: hit.excerptChars > 0 ? clean(hit.text.slice(0, hit.excerptChars)) : "",
      shortened: hit.excerptChars > 0 && hit.excerptChars < hit.text.length,
    };
  });
  const step = (id: string) => result.trace.find(item => item.id === id);
  const sources = config.sources.map(source => {
    const count = entries.filter(item => item.source === source).length;
    if (source === "archive") {
      const status = !result.archiveStats?.at ? "missing" : !result.archiveStats.complete ? "partial" : "searched";
      return { source, count, status, scanned: step("archive")?.count ?? 0, limited: result.limited };
    }
    const status = !result.stats ? "missing" : step("qa")?.status === "skipped" ? "keywords" : "searched";
    return { source, count, status };
  });
  return { config, sources, entries, at: result.observedAt, chars: result.contextPreview?.length ?? 0 };
}
