const REDACTION_RULES: Array<{ pattern: RegExp; replacement: string }> = [
  // PEM private key blocks
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED_PRIVATE_KEY]",
  },
  // Telegram Bot API URLs embedding token
  {
    pattern: /https?:\/\/api\.telegram\.org\/(?:file\/)?bot\d{8,12}:[A-Za-z0-9_-]{20,}/gi,
    replacement: "https://api.telegram.org/[REDACTED_TG_BOT_URL]",
  },
  // Telegram Bot API tokens (e.g., 1234567890:AA...)
  { pattern: /\b\d{8,12}:[A-Za-z0-9_-]{30,}\b/g, replacement: "[REDACTED_TG_TOKEN]" },
  // OpenAI / proxy / Anthropic / GitHub / Google / AWS API keys
  { pattern: /\b(?:sk-(?:proj-|proxy-|ant-)?[A-Za-z0-9_-]{16,})\b/g, replacement: "[REDACTED_API_KEY]" },
  { pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, replacement: "[REDACTED_GH_TOKEN]" },
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g, replacement: "[REDACTED_GOOGLE_KEY]" },
  { pattern: /\bAKIA[0-9A-Z]{16}\b/g, replacement: "[REDACTED_AWS_KEY]" },
  // Bearer JWT / OAuth tokens & standalone JWTs
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/gi, replacement: "Bearer [REDACTED_TOKEN]" },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: "[REDACTED_JWT]",
  },
  // GramJS StringSession base64 payloads (long single token starting with 1A/1B)
  { pattern: /\b1[AB][A-Za-z0-9+/=_-]{140,}\b/g, replacement: "[REDACTED_TG_SESSION]" },
  // Explicit key=value credential pairs
  {
    pattern:
      /\b(password|passwd|pwd|secret|api_key|apikey|api_hash|access_token|bot_token|session_string|otp)\s*[:=]\s*["']?([^\s"']{4,})["']?/gi,
    replacement: "$1=[REDACTED]",
  },
  // 16-digit payment card numbers (spaced or hyphenated)
  { pattern: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g, replacement: "[REDACTED_CARD]" },
];

export interface RedactionResult {
  text: string;
  redacted: boolean;
}

/**
 * Masks API keys, bot tokens, passwords, and payment card numbers before
 * persisting chat interactions into long-term datasets or SQLite indexes.
 */
export function redactSensitiveText(raw: string): RedactionResult {
  let text = raw;
  let redacted = false;

  for (const rule of REDACTION_RULES) {
    const next = text.replace(rule.pattern, rule.replacement);
    if (next !== text) {
      redacted = true;
      text = next;
    }
  }

  return { text, redacted };
}

/**
 * Zero-cost heuristic signal scorer (0.0 – 1.0) to filter out pure noise
 * ("=]]", "haha", "ok") while preserving meaningful statements and questions.
 */
export function computeMessageSignalScore(text: string, kind: "qa" | "signal_msg"): number {
  if (kind === "qa") return 1.0;

  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("/")) return 0;

  // Reject pure laughs, short acknowledgments, or bare emojis
  if (
    /^(?:ok+|oke+|okie+|uh+|uhm+|ừ+|ờ+|à+|ồ+|vâng|dạ|rồi|xong|yes|no|kk+|haha+|hihi+|hehe+|kaka+|lmao|lol|vl|vcl|đỉnh|chuẩn|ngon|hay|tốt|=\]\]|:\)\)|:\(\()$/i.test(
      trimmed,
    )
  ) {
    return 0.05;
  }

  const normalized = trimmed
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d");
  const alnumLen = normalized.replace(/[^a-zA-Z0-9]/g, "").length;
  // Preserve short but high-value messages containing numbers, picks, schedules, prices, or mentions
  // (e.g., "chốt 78", "06 với 46", "7h nhậu", "mua FPT 130")
  const hasCompactFactSignal =
    alnumLen >= 5 &&
    /(?:chot|danh|chon|theo|keo|xsmb|vietlott|gia|mua|ban|hen|lich|@|\b\d{2,}\b|\b\d{1,2}h\d{0,2}\b)/i.test(
      normalized,
    );
  if (alnumLen < 12 && !hasCompactFactSignal) return 0.15;

  let score = hasCompactFactSignal && alnumLen < 12 ? 0.5 : 0.45;
  if (alnumLen >= 30) score += 0.15;
  if (/[?]|(?:tại sao|làm sao|cách nào|như thế nào|bao nhiêu|ở đâu|khi nào|ai biết)/i.test(trimmed)) {
    score += 0.2;
  }
  if (/https?:\/\//i.test(trimmed)) {
    score += 0.15;
  }
  if (/(?:tôi|mình|anh|em|chị|tao)\s+(?:thích|ghét|đang|muốn|cần|hay|quen|dùng|làm)/i.test(trimmed)) {
    score += 0.15;
  }

  return Math.min(0.95, Number(score.toFixed(2)));
}
