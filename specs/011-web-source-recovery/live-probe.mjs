// Read-only URL checks; no Telegram API or production ingestion.
import fs from "node:fs/promises";
import { handleIntelligenceAction } from "../../dist/telegram/actions/intelligence-actions.js";
import { fetchSafeWebPage } from "../../dist/tools/web-fetcher.js";

const reports = [];
for (const url of process.argv.slice(2)) {
  const state = { lines: [], observations: [], isAdmin: false };
  await handleIntelligenceAction({ type: "fetch_url", url }, { chatId: 0, userId: 0, role: "member", deadlineMs: Date.now() + 30000 }, { audit: { log: async () => undefined } }, state);
  const observation = state.observations[0];
  const result = observation.status === "failed" ? JSON.parse(observation.output) : { content: observation.output };
  const report = { requestedUrl: url, status: observation.status, groupErrorLines: state.lines.length, result, verifiedCandidates: [] };
  for (const candidate of (result.recovery?.links ?? []).slice(0, 3)) {
    try {
      const query = new URL(url).pathname.split("/").filter(Boolean).at(-1);
      const page = await fetchSafeWebPage(candidate.url, { linkQuery: query });
      report.verifiedCandidates.push({ requestedUrl: candidate.url, finalUrl: page.url, title: page.title, excerptChars: page.excerpt.length, nextLinks: page.links.slice(0, 4) });
    } catch (error) { report.verifiedCandidates.push({ requestedUrl: candidate.url, error: error.message }); }
  }
  reports.push(report);
  console.log(JSON.stringify({ ...report, result: { ...result, recovery: result.recovery ? { ...result.recovery, links: result.recovery.links.slice(0, 6) } : undefined } }));
}
await fs.writeFile(new URL("live-probe.json", import.meta.url), JSON.stringify({ at: new Date().toISOString(), externalPosts: 0, reports }, null, 2) + "\n");
