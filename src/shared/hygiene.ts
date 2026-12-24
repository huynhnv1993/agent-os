/**
 * Zero-dependency memory hygiene guards shared across storage & AI layers (v16.1 Clean Layering).
 */

function stripVietnameseAccents(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase();
}

export function trimAtWordBoundary(input: string, maxLen: number): string {
  const clean = input.trim().replace(/\s+/g, " ");
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastSpace = slice.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxLen * 0.6)) {
    return slice.slice(0, lastSpace).trim();
  }
  return slice.trim();
}

export function isBotSpeakerName(name: string): boolean {
  return /(?:\[\s*bot\s*\]|@[a-z0-9_]+bot\b)/i.test(name.trim());
}

/**
 * Blocks the Capability Self-Limitation Echo Chamber:
 * Never distill statements about the bot's OWN tools, limitations, modes, mute commands,
 * or past bugs into persistent `knowledge_items` or `cognitive_assets`.
 */
export function isBotSelfMetaKnowledge(
  topic: string,
  questionPattern: string,
  distilledAnswer: string,
): boolean {
  const norm = stripVietnameseAccents(`${topic} ${questionPattern} ${distilledAnswer}`);
  const capabilityLimitationPatterns: readonly RegExp[] = [
    /\bbot\s+(?:hien\s+)?(?:khong|chua)\s+co\s+cong\s+cu\b/,
    /\bbot\s+(?:chi\s+co\s+cong\s+cu|khong\s+the\s+(?:tu\s+)?(?:tim|quet|cat|crop|chinh\s+sua|xuat|gui\s+lai))\b/,
    /\b(?:chua|khong)\s+co\s+cong\s+cu\s+(?:crop|cat|quet|tim\s+anh|chinh\s+sua)\b/,
    /\b(?:che\s+do\s+im\s+lang\s+cung|mute_group|set_chat_mode|\/unmute|che\s+do\s+(?:social|party|strict|lurker|followup))\b/,
    /\b(?:tai\s+sao\s+bot|co\s+che\s+(?:tu\s+dong\s+tra\s+loi|nhan\s+dien\s+(?:va\s+phan\s+hoi|thanh\s+vien)|ghi\s+nhan\s+danh\s+sach|biet\s+danh\s+bot|luu\s+tru\s+du\s+lieu\s+khuon\s+mat))\b/,
    /\b(?:biet\s+danh\s+(?:rieng|chung)\s+(?:cho\s+)?bot|dat\s+biet\s+danh\s+(?:cho\s+)?bot)\b/,
    /\b(?:bo\s+loc\s+ben\s+ngoai|he\s+thong\s+ben\s+ngoai\s+(?:co\s+the\s+)?khong\s+(?:chuyen\s+tiep|day))\b/,
    /\b(?:phan\s+biet\s+che\s+do\s+co\s+san\s+va\s+rule|ghi\s+hanh\s+vi\s+.*vao\s+rule)\b/,
  ];
  return capabilityLimitationPatterns.some((re) => re.test(norm));
}

export function isTransientBotOperationDecision(summary: string): boolean {
  const norm = stripVietnameseAccents(summary);
  const transientPatterns: readonly RegExp[] = [
    /\b(?:bat\s+che\s+do\s+im\s+lang|mute_group|unmute|mo\s+gioi\s+han\s+tuong\s+tac)\b/,
    /\b(?:chuyen\s+bot\s+.*sang\s+che\s+do|set_chat_mode)\b/,
    /\b(?:them\s+rule|cap\s+nhat\s+rule|thiet\s+lap\s+quy\s+tac\s+nhom\s+cho\s+bot|yeu\s+cau\s+luu\s+rule|khong\s+ghi\s+cac\s+hanh\s+vi\s+thuoc\s+che\s+do)\b/,
    /\b(?:bot\s+(?:be\s+bu|cuc\s+suc)?\s*(?:phai\s+nhan\s+dien|khong\s+can\s+tag|can\s+tra\s+loi)|sua\s+luong\s+break\s+khi\s+bot)\b/,
  ];
  return transientPatterns.some((re) => re.test(norm));
}
