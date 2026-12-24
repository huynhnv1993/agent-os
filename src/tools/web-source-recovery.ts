import { SafeExternalHttpError } from "../security/safe-fetch.js";
import { fetchSafeWebPage } from "./web-fetcher.js";

/** Bounded index navigation for missing pages only; never an access-challenge bypass. */
export async function recoverMissingWebPage(error: SafeExternalHttpError, deadlineMs?: number, query?: string) {
  const recovery: { inspectedIndexes: string[]; discoveredFrom?: string; links: { title: string; url: string }[] } = {
    inspectedIndexes: [], links: [],
  };
  if (error.status !== 404 && error.status !== 410) return recovery;
  const parent = new URL(error.url);
  parent.search = "";
  parent.hash = "";
  const segments = parent.pathname.split("/").filter(Boolean);
  const linkQuery = query ?? segments.at(-1) ?? "";
  for (let attempt = 0; attempt < 2 && segments.length > 0; attempt++) {
    segments.pop();
    parent.pathname = `/${segments.join("/")}${segments.length ? "/" : ""}`;
    const remainingMs = deadlineMs === undefined ? 12000 : Math.min(12000, deadlineMs - Date.now());
    if (remainingMs <= 0) break;
    recovery.inspectedIndexes.push(parent.href);
    try {
      const page = await fetchSafeWebPage(parent.href, { linkQuery, timeoutMs: remainingMs });
      recovery.discoveredFrom = page.url;
      recovery.links = page.links.filter(link => link.url !== error.url);
      // Reachable indexes with no links are not evidence for guessed URLs.
      break;
    } catch (parentError) {
      if (!(parentError instanceof SafeExternalHttpError) || ![404, 410].includes(parentError.status)) break;
    }
  }
  return recovery;
}
