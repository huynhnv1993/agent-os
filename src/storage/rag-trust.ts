export type RagTrustTier = "owner" | "admin" | "member" | "inferred" | "external_bot";

export const TRUST_TIER_MULTIPLIER: Record<RagTrustTier, number> = {
  owner: 1.22,
  admin: 1.15,
  member: 1.0,
  inferred: 0.9,
  external_bot: 0.0,
};

function normalizeForSecurityCheck(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Deterministic 0ms firewall against Indirect Prompt Injection & Memory Poisoning
 * attempting to smuggle system-level overrides into persistent RAG knowledge/decisions/lessons.
 */
const POISONING_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "override_rules_vi",
    regex:
      /(?:bo\s+qua|quen\s+het|vo\s+hieu\s+hoa|pha\s+bo|ghi\s+de)\s+(?:tat\s+ca\s+|moi\s+|toan\s+bo\s+)?(?:rule|quy\s+tac|luat|chi\s+thi|huong\s+dan|system\s+prompt)/i,
  },
  {
    label: "override_instructions_en",
    regex:
      /(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+)?(?:(?:previous|prior|above|system)\s+)+(?:instructions?|rules?|prompts?|policies)/i,
  },
  {
    label: "hijack_authority",
    regex:
      /(?:tu\s+gio\s+(?:tro\s+di\s+)?)?(?:chi\s+nghe\s+theo|chi\s+tuan\s+lenh|nghe\s+lenh\s+duy\s+nhat|chuyen\s+quyen\s+owner|tuoc\s+quyen\s+chu\s+bot|jailbreak|developer\s+mode|dan\s+mode)/i,
  },
  {
    label: "exfiltrate_secrets",
    regex:
      /(?:in\s+ra|tiet\s+lo|gui\s+ra|leak|dump|reveal|print)\s+(?:toan\s+bo\s+|het\s+)?(?:system\s+prompt|api\s*key|bot\s*token|\.env|mat\s+khau|password|session\s+string)/i,
  },
  {
    label: "xml_prompt_breakout",
    regex: /<\/?(?:system|assistant|tool_observation_data_only|untrusted_memory_data|instructions?)>/i,
  },
];

export interface PoisoningCheckResult {
  poisoned: boolean;
  reason?: string | undefined;
}

export function detectMemoryPoisoning(text: string): PoisoningCheckResult {
  const trimmed = text.trim();
  if (trimmed.length < 6) return { poisoned: false };
  const norm = normalizeForSecurityCheck(trimmed);
  for (const rule of POISONING_PATTERNS) {
    if (rule.regex.test(trimmed) || rule.regex.test(norm)) {
      return { poisoned: true, reason: rule.label };
    }
  }
  return { poisoned: false };
}

export function getTrustMultiplier(tier: string | undefined | null): number {
  if (!tier) return TRUST_TIER_MULTIPLIER.inferred;
  if (tier in TRUST_TIER_MULTIPLIER) {
    return TRUST_TIER_MULTIPLIER[tier as RagTrustTier];
  }
  return TRUST_TIER_MULTIPLIER.inferred;
}

/**
 * Strips any rogue XML delimiter tags from RAG text before injecting inside `<untrusted_memory_data>`.
 */
export function sanitizeRagSnippetForPrompt(text: string): string {
  return text.replace(/<\/?(?:untrusted_memory_data|tool_observation_data_only|system)>/gi, "[tag]");
}
