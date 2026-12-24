import { createHash } from "node:crypto";
import type { LearningSource, LearningToolStatus } from "./learning-admission.js";

/** Turn-local accounting of fetched excerpts. Different URLs do not prove independent reporting. */
export function summarizeResearchEvidence(chatId: number, sources: readonly LearningSource[], results: readonly { tool: string; status: LearningToolStatus }[]) {
  const fetchResults = results.filter(result => result.tool === "fetch_url");
  if (!fetchResults.length) return undefined;
  const entries: Array<{ url: string; host: string; digest: string }> = [];
  let omittedSources = 0;
  let retainedUrlBytes = 0;
  for (const source of sources) {
    if (source.chatId !== chatId || source.status !== "success" || source.kind !== "document" || source.tool?.name !== "fetch_url") continue;
    const result = results[source.tool.resultIndex];
    if (result?.tool !== "fetch_url" || result.status !== "success") continue;
    try {
      const url = new URL(source.sourceRef);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !source.content.trim()) continue;
      url.hash = "";
      const urlBytes = Buffer.byteLength(url.href, "utf8");
      if (entries.length >= 24 || source.content.length > 8000 || url.href.length > 2048 || retainedUrlBytes + urlBytes > 4096) { omittedSources++; continue; }
      retainedUrlBytes += urlBytes;
      entries.push({ url: url.href, host: url.hostname,
        digest: createHash("sha256").update(source.content.normalize("NFC").replace(/\s+/gu, " ").trim()).digest("hex") });
    } catch { /* Invalid references provide no fetched evidence. */ }
  }
  const groups: Array<{ entries: typeof entries; reasons: Set<string> }> = [];
  for (const entry of entries) {
    const matching = groups.filter(group => group.entries.some(other => other.url === entry.url || other.digest === entry.digest));
    const merged = { entries: [entry], reasons: new Set<string>() };
    for (const group of matching) {
      if (group.entries.some(other => other.url === entry.url)) merged.reasons.add("same_url");
      if (group.entries.some(other => other.digest === entry.digest)) merged.reasons.add("identical_excerpt");
      for (const reason of group.reasons) merged.reasons.add(reason);
      merged.entries.push(...group.entries);
      groups.splice(groups.indexOf(group), 1);
    }
    groups.push(merged);
  }
  return {
    fetchedAttempts: fetchResults.length,
    successfulAttempts: fetchResults.filter(result => result.status === "success").length,
    failedOrUnknownAttempts: fetchResults.filter(result => result.status !== "success").length,
    sourceGroups: groups.map((group, index) => ({ id: `web-source-${index + 1}`,
      urls: [...new Set(group.entries.map(entry => entry.url))], hosts: [...new Set(group.entries.map(entry => entry.host))],
      duplicateReasons: [...group.reasons].sort(), differingExcerpts: new Set(group.entries.map(entry => entry.digest)).size > 1,
    })),
    omittedSources, completeness: "bounded_fetched_excerpts_only" as const,
    independence: "unverified" as const, claimPeriods: "unverified" as const,
    guidance: "Search snippets and observed links are navigation, not fetched evidence. URLs in one group must not count as independent corroboration. Different groups/hosts still need provenance review. Different excerpts from the same URL may reflect query selection or changes, not necessarily contradictory claims. Match entity, unit and reporting period before comparing figures; state conflicts and missing periods explicitly. Fetch time is not publication or observation time. Do not infer completeness or truth from successful HTTP status.",
  };
}
