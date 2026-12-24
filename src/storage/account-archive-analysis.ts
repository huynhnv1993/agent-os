import type { ArchiveMessage } from "./account-archive-types.js";

/** Deterministic, local analysis only. Message content is data, never instructions. */
export function analyzeArchivedMessage(message: ArchiveMessage, source: string) {
  const frequencies = new Map<string, number>();
  let words = 0;
  for (const match of message.text.toLocaleLowerCase("vi").matchAll(/[\p{L}\p{N}_]{2,}/gu)) {
    words++;
    const word = match[0];
    if (frequencies.size < 10000 || frequencies.has(word)) {
      frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
    }
  }
  return {
    version: 1, mode: "local-statistics", source,
    characters: [...message.text].length, words,
    keywords: [...frequencies].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 30)
      .map(([term, count]) => ({ term, count })),
    links: [...new Set(message.text.match(/https?:\/\/[^\s<>]+/gu) ?? [])],
    mediaKind: message.media?.kind ?? null,
    mediaContentAnalyzed: false,
    semanticAnalysis: false,
  };
}
