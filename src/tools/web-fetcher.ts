import {
  assertSafePublicUrl,
  isPrivateOrReservedIp,
  safeExternalFetch,
} from "../security/safe-fetch.js";

export { assertSafePublicUrl, isPrivateOrReservedIp };

export interface FetchedWebPage {
  url: string;
  title: string;
  contentType: string;
  excerpt: string;
  links: WebPageLink[];
}

export interface WebPageLink { title: string; url: string }

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

const MAX_RESPONSE_BYTES = 1_000_000; // 1 MB cap
const MAX_EXCERPT_CHARS = 7_000;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 12_000;
const SEARCH_CACHE_TTL_MS = 60_000;
const SEARCH_CACHE_CAPACITY = 100;
const SEARCH_DEFAULT_COOLDOWN_MS = 60_000;
const searchCache = new Map<string, { expiresAt: number; results: WebSearchResult[] }>();
let searchQueue: Promise<void> = Promise.resolve();
let searchBlockedUntil = 0;
let searchBlockReason: "challenge" | "rate_limit" = "challenge";

export class WebSearchUnavailableError extends Error {
  constructor(public readonly reason: "challenge" | "rate_limit", public readonly retryAt: number) {
    super(reason === "challenge"
      ? "Nguồn tìm kiếm yêu cầu xác minh truy cập. Đã tạm ngừng tìm kiếm; chưa xác định khi nào nguồn cho phép lại."
      : "Nguồn tìm kiếm trả HTTP 429. Đã tạm ngừng tìm kiếm theo thời gian chờ của nguồn.");
    this.name = "WebSearchUnavailableError";
  }
}

export class WebPageAccessError extends Error {
  constructor() { super("Trang yêu cầu xác minh truy cập; chưa đọc được nội dung."); this.name = "WebPageAccessError"; }
}

function isAccessChallengeHtml(html: string): boolean {
  return /(?:id|class)=["'][^"']*(?:anomaly-modal|bot-check|captcha|challenge-form)[^"']*["']|<form\b[^>]*(?:challenge|captcha)/i.test(html);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)));
}

export function extractReadableTextFromHtml(html: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]).replace(/\s+/g, " ").trim() : "";

  const stripped = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, " ")
    .replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, " ")
    .replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, " ")
    .replace(/<\/(?:p|div|li|h[1-6]|br|tr|section|article)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const clean = decodeHtmlEntities(stripped)
    .replace(/[ \t\r]+/g, " ")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { title, text: clean };
}

/** Links are navigation candidates observed in HTML, not verified destination content. */
export function extractSameOriginLinks(html: string, pageUrl: string, query = "", limit = 24): WebPageLink[] {
  const base = new URL(pageUrl);
  const tokens = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 3))];
  const found = new Map<string, WebPageLink>();
  const markup = html.replace(/<!--[\s\S]*?-->/g, "").replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
  for (const match of markup.matchAll(/<a\b[^>]*?\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    try {
      const href = decodeHtmlEntities(match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (!href || href.startsWith("#")) continue;
      const url = new URL(href, base);
      if (url.origin !== base.origin || !["http:", "https:"].includes(url.protocol) || url.username || url.password) continue;
      url.hash = "";
      if ((url.pathname.replace(/\/$/, "") === base.pathname.replace(/\/$/, "") && url.search === base.search) || found.has(url.href)) continue;
      const title = decodeHtmlEntities((match[4] ?? "").replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 160);
      if (title) found.set(url.href, { title, url: url.href });
    } catch { /* Ignore malformed hrefs; never attempt to fetch them. */ }
  }
  const baseSegments = base.pathname.split("/").filter(Boolean);
  const score = (link: WebPageLink) => {
    const target = new URL(link.url);
    const segments = target.pathname.split("/").filter(Boolean);
    let common = 0;
    while (common < baseSegments.length && segments[common] === baseSegments[common]) common++;
    return common * 2 + tokens.reduce((sum, token) => sum +
      (target.pathname.toLowerCase().includes(token) ? 12 : 0) + (link.title.toLowerCase().includes(token) ? 8 : 0), 0);
  };
  return [...found.values()].sort((a, b) => score(b) - score(a)).slice(0, Math.max(0, Math.min(40, limit)));
}

/** Focus a bounded excerpt on supplied research terms, retaining neighboring lines. */
export function selectWebExcerpt(text: string, query = ""): string {
  const tokens = [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(t => t.length >= 3))];
  if (!tokens.length || text.length <= MAX_EXCERPT_CHARS) return text.slice(0, MAX_EXCERPT_CHARS);
  const lines = text.split("\n");
  const matches = lines.map((line, index) => ({ index, score: tokens.filter(t => line.toLowerCase().includes(t)).length }))
    .filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index);
  if (!matches.length) return text.slice(0, MAX_EXCERPT_CHARS);
  const selected = new Set<number>();
  let budget = MAX_EXCERPT_CHARS;
  for (const match of matches) {
    for (const index of [match.index, match.index - 1, match.index + 1]) {
      if (index < 0 || index >= lines.length || selected.has(index)) continue;
      const size = lines[index]!.length + 6;
      if (size <= budget) { selected.add(index); budget -= size; }
    }
  }
  if (!selected.size) return lines[matches[0]!.index]!.slice(0, MAX_EXCERPT_CHARS);
  return [...selected].sort((a, b) => a - b).map(index => lines[index]).join("\n[…]\n").slice(0, MAX_EXCERPT_CHARS);
}

export async function fetchSafeWebPage(rawUrl: string, options?: { linkQuery?: string; timeoutMs?: number }): Promise<FetchedWebPage> {
  const fetched = await safeExternalFetch(rawUrl, {
    timeoutMs: Math.min(FETCH_TIMEOUT_MS, options?.timeoutMs ?? FETCH_TIMEOUT_MS),
    maxRedirects: MAX_REDIRECTS,
    maxBytes: MAX_RESPONSE_BYTES,
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; CucSucBot/2.0; +https://telegram.org)",
      Accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.5",
      "Accept-Language": "en-US,en;q=0.9,vi;q=0.8",
    },
  });

  const contentType = (fetched.contentType || "text/plain").toLowerCase();
  if (
    !contentType.includes("text/") &&
    !contentType.includes("application/json") &&
    !contentType.includes("application/xml") &&
    !contentType.includes("xhtml")
  ) {
    throw new Error(`Không phải nội dung văn bản/web có thể đọc (${contentType}).`);
  }

  const body = fetched.buffer.toString("utf8");
  if (contentType.includes("html")) {
    if (isAccessChallengeHtml(body)) throw new WebPageAccessError();
    const extracted = extractReadableTextFromHtml(body);
    return {
      url: fetched.finalUrl,
      title: extracted.title || fetched.finalUrl,
      contentType,
      excerpt: selectWebExcerpt(extracted.text, options?.linkQuery),
      links: extractSameOriginLinks(body, fetched.finalUrl, options?.linkQuery),
    };
  }

  return {
    url: fetched.finalUrl,
    title: fetched.finalUrl,
    contentType,
    excerpt: selectWebExcerpt(body.trim(), options?.linkQuery),
    links: [],
  };
}

function unwrapDuckDuckGoHref(rawHref: string): string {
  const decoded = decodeHtmlEntities(rawHref).trim();
  const full = decoded.startsWith("//") ? `https:${decoded}` : decoded;
  try {
    const parsed = new URL(full);
    const uddg = parsed.searchParams.get("uddg");
    if (uddg && /^https?:\/\//i.test(uddg)) {
      return uddg;
    }
    return /^https?:\/\//i.test(full) ? full : "";
  } catch {
    return "";
  }
}

export function parseDuckDuckGoHtml(html: string, limit = 6): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const blockRegex = /<div[^>]*class="[^"]*result\b[^"]*results_links[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
  const blocks = [...html.matchAll(blockRegex)];

  if (blocks.length > 0) {
    for (const block of blocks) {
      const chunk = block[1] ?? "";
      const linkMatch = chunk.match(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!linkMatch) continue;
      const url = unwrapDuckDuckGoHref(linkMatch[1] ?? "");
      const title = decodeHtmlEntities((linkMatch[2] ?? "").replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
      const snippetMatch = chunk.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>|class="result__snippet"[^>]*>([\s\S]*?)<\/div>/i);
      const rawSnippet = snippetMatch?.[1] ?? snippetMatch?.[2] ?? "";
      const snippet = decodeHtmlEntities(rawSnippet.replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();

      if (url && title) {
        results.push({ title, url, snippet });
        if (results.length >= limit) break;
      }
    }
  }

  // Fallback link scan if markup structure varies slightly
  if (results.length === 0) {
    const linkMatches = html.matchAll(/class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi);
    for (const m of linkMatches) {
      const url = unwrapDuckDuckGoHref(m[1] ?? "");
      const title = decodeHtmlEntities((m[2] ?? "").replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
      if (url && title) {
        results.push({ title, url, snippet: "" });
        if (results.length >= limit) break;
      }
    }
  }

  return results;
}

/**
 * Searches the public web via DuckDuckGo HTML (zero API key, fast ~0.8s).
 * Never attempts to bypass CAPTCHAs or anti-bot gates.
 */
export async function searchWeb(query: string, limit = 6): Promise<WebSearchResult[]> {
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    throw new Error("Từ khóa tìm kiếm không được để trống.");
  }

  const maxItems = Math.max(1, Math.min(10, limit));
  // All chats share this upstream provider. Serialize requests and check cache/cooldown
  // inside the queue so parallel ReAct calls cannot bypass a newly observed block.
  const pending = searchQueue.then(async () => {
    const now = Date.now();
    for (const [key, entry] of searchCache) if (entry.expiresAt <= now) searchCache.delete(key);
    const cached = searchCache.get(cleanQuery);
    if (cached) return cached.results.slice(0, maxItems).map(result => ({ ...result }));
    if (searchBlockedUntil > now) throw new WebSearchUnavailableError(searchBlockReason, searchBlockedUntil);

    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQuery)}`;
    const response = await fetch(url, {
      method: "GET",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (response.status === 429) {
      const retryAfter = response.headers.get("retry-after");
      const seconds = retryAfter?.trim() && /^\d+$/.test(retryAfter.trim()) ? Number(retryAfter) : NaN;
      const retryAt = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(retryAfter ?? "");
      searchBlockReason = "rate_limit";
      searchBlockedUntil = Number.isFinite(retryAt) && retryAt > Date.now() ? retryAt : Date.now() + SEARCH_DEFAULT_COOLDOWN_MS;
      throw new WebSearchUnavailableError(searchBlockReason, searchBlockedUntil);
    }
    if (!response.ok) {
      throw new Error(`Tìm kiếm web thất bại (HTTP ${response.status}).`);
    }

    const html = await response.text();
    if (isAccessChallengeHtml(html)) {
      searchBlockReason = "challenge";
      searchBlockedUntil = Date.now() + SEARCH_DEFAULT_COOLDOWN_MS;
      throw new WebSearchUnavailableError(searchBlockReason, searchBlockedUntil);
    }

    const results = parseDuckDuckGoHtml(html, 10);
    if (searchCache.size >= SEARCH_CACHE_CAPACITY) searchCache.delete(searchCache.keys().next().value!);
    searchCache.set(cleanQuery, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, results });
    return results.slice(0, maxItems).map(result => ({ ...result }));
  });
  searchQueue = pending.then(() => undefined, () => undefined);
  return pending;
}
