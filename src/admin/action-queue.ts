import type { ActionRequestRecord } from "./action-worker.js";

/** Alternate collection and analysis passes; rotate older work within each lane. */
export function orderActionQueue<T extends Pick<ActionRequestRecord, "id" | "action" | "startedAt">>(requests: T[],
  results: ReadonlyMap<string, { status: string; updatedAt: string; retryAt?: number | undefined }>,
  options: { now: number; activeId?: string | null }) {
  const unique = [...new Map(requests.map(req => [req.id, req])).values()];
  let lastAt = -Infinity;
  let lastWasPull = true;
  for (const req of unique) {
    const at = Date.parse(results.get(req.id)?.updatedAt ?? "");
    if (Number.isFinite(at) && at >= lastAt && at <= options.now + 5000) {
      lastAt = at; lastWasPull = req.action === "pull_all";
    }
  }
  const eligible = unique.filter(req => {
    const result = results.get(req.id);
    return req.id && req.id !== options.activeId && result?.status !== "completed" && result?.status !== "failed"
      && (result?.retryAt ?? 0) <= options.now;
  }).sort((a, b) => Date.parse(results.get(a.id)?.updatedAt ?? a.startedAt)
    - Date.parse(results.get(b.id)?.updatedAt ?? b.startedAt) || a.id.localeCompare(b.id));
  const pulls = eligible.filter(req => req.action === "pull_all");
  const analyses = eligible.filter(req => req.action !== "pull_all");
  const ordered: T[] = [];
  let pull = 0, analysis = 0;
  let takePull = !lastWasPull;
  while (pull < pulls.length || analysis < analyses.length) {
    if ((takePull && pull < pulls.length) || analysis >= analyses.length) ordered.push(pulls[pull++]!);
    else ordered.push(analyses[analysis++]!);
    takePull = !takePull;
  }
  return ordered;
}
