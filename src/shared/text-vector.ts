/**
 * Zero-dependency pure text, Vietnamese normalization, FTS5 query, chunking,
 * and normalized Float32 vector math utilities (v16.1 Clean Layering).
 */

export const VIETNAMESE_RAG_STOPWORDS = new Set([
  "anh", "chi", "em", "ong", "ba", "sep", "thay", "ban", "minh", "tao", "may",
  "bu", "be", "cuc", "suc", "bot", "oi", "nha", "nhe", "nhi", "voi", "ve",
  "cho", "giup", "ho", "xem", "nao", "di", "thoi", "qua", "lam", "sao", "the",
  "gi", "cua", "la", "co", "khong", "ko", "kh", "dc", "duoc", "bi", "biet",
  "hoi", "nho", "cai", "nay", "kia", "do", "day", "mot", "nhung", "cac",
  "trong", "tren", "duoi", "tu", "den", "khi", "neu", "thi", "ma", "va", "hay",
  "hoac", "de", "bang", "nhu", "huong", "dan", "cach", "tai", "bao", "nhieu",
  "ai", "dau", "vua", "dang", "da", "se", "roi", "chua", "hom", "ra",
]);

export function normalizeVietnameseSearchText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function extractQueryTokens(rawQuery: string): string[] {
  return Array.from(
    new Set(
      normalizeVietnameseSearchText(rawQuery)
        .split(/[^a-z0-9_]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 2),
    ),
  ).slice(0, 8);
}

export function extractRagQueryTokens(rawQuery: string): string[] {
  const all = extractQueryTokens(rawQuery);
  const content = all.filter((t) => !VIETNAMESE_RAG_STOPWORDS.has(t));
  return (content.length >= 2 ? content : all).slice(0, 6);
}

export function toFtsAndQuery(tokens: string[]): string {
  return tokens.map((t) => `"${t}"*`).join(" ");
}

export function toFtsOrQuery(tokens: string[]): string {
  return tokens.map((t) => `"${t}"*`).join(" OR ");
}

export function countMatchedTokens(searchText: string, tokens: string[]): number {
  let matched = 0;
  for (const tok of tokens) {
    if (searchText.includes(tok)) {
      matched += 1;
    }
  }
  return matched;
}

export function extractMentionedUsernames(text: string, excludeUsername?: string): string[] {
  const excluded = excludeUsername?.replace(/^@/, "").toLowerCase();
  const matches = text.matchAll(/(?:^|[^a-zA-Z0-9_])@([a-zA-Z][a-zA-Z0-9_]{2,31})\b/g);
  const unique = new Set<string>();
  for (const m of matches) {
    const uname = m[1]?.toLowerCase();
    if (!uname || uname === excluded) continue;
    unique.add(uname);
    if (unique.size >= 10) break;
  }
  return [...unique];
}

export function groupDirRel(chatId: number): string {
  if (!Number.isSafeInteger(chatId)) {
    throw new Error(`Invalid Telegram chatId: ${chatId}`);
  }
  return `.bot/groups/${String(chatId).replace("-", "m")}`;
}

export function memberInsightRel(chatId: number, userId: number): string {
  return `${groupDirRel(chatId)}/members/${userId}/INSIGHTS.json`;
}

function tokenizeNormalizedForDedup(normText: string): Set<string> {
  return new Set(
    normText
      .split(/[^a-z0-9_]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2),
  );
}

export function computeTokenJaccard(a: string, b: string): number {
  const sa = tokenizeNormalizedForDedup(a);
  const sb = tokenizeNormalizedForDedup(b);
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const tok of sa) {
    if (sb.has(tok)) inter += 1;
  }
  const union = sa.size + sb.size - inter;
  return union > 0 ? inter / union : 0;
}

export function cosineSimilarityNormalized(a: Float32Array, b: Float32Array): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
  }
  return dot;
}

export function float32ToBlob(vec: Float32Array): Uint8Array {
  return new Uint8Array(vec.buffer, vec.byteOffset, vec.byteLength);
}

export function blobToFloat32(blob: Uint8Array): Float32Array {
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float32Array(copy.buffer);
}

export function computeRecencyMultiplier(isoTimestamp: string, nowMs: number): number {
  const ts = Date.parse(isoTimestamp);
  if (!Number.isFinite(ts)) return 1;
  const ageDays = Math.max(0, (nowMs - ts) / 86_400_000);
  return 1 + 0.25 * Math.exp(-ageDays / 14);
}

export function splitIntoRagChunks(
  rawText: string,
  chunkSize = 500,
  overlap = 80,
  maxChunks = 40,
): string[] {
  const clean = rawText.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];

  const chunks: string[] = [];
  let start = 0;
  const safeOverlap = Math.min(overlap, Math.floor(chunkSize / 3));

  while (start < clean.length && chunks.length < maxChunks) {
    let end = Math.min(clean.length, start + chunkSize);
    if (end < clean.length) {
      const minBreak = start + Math.floor(chunkSize * 0.65);
      const slice = clean.slice(minBreak, end);
      const paraIdx = slice.lastIndexOf("\n\n");
      const nlIdx = slice.lastIndexOf("\n");
      const sentMatch = slice.match(/.*[.!?。]\s/s);
      if (paraIdx >= 0) {
        end = minBreak + paraIdx;
      } else if (nlIdx >= 0) {
        end = minBreak + nlIdx;
      } else if (sentMatch) {
        end = minBreak + sentMatch[0].length;
      } else {
        const spaceIdx = slice.lastIndexOf(" ");
        if (spaceIdx > 0) end = minBreak + spaceIdx;
      }
    }

    const piece = clean.slice(start, end).trim();
    if (piece.length >= 20) {
      chunks.push(piece);
    }
    if (end >= clean.length) break;
    const nextStart = Math.max(start + 1, end - safeOverlap);
    start = nextStart;
  }

  return chunks;
}
