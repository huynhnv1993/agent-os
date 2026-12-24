import type { DatabaseSync } from "node:sqlite";

/** Keep numbers, accents, negation and qualifiers; only normalize surface spacing/case. */
export function normalizeKnowledgeClaim(value: string): string {
  return value.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "").trim();
}

/** A fresh per-operation view of existing correction links, never a durable cache. */
export function readKnowledgeCorrections(db: DatabaseSync): {
  containsRetiredClaim(text: string, sourceUserId?: number): boolean;
  filterText(text: string, sourceUserId?: number): string;
} {
  // Bound projection work. At overflow, historical evidence is unavailable until
  // reviewed instead of silently ignoring corrections outside the loaded window.
  const rows = db.prepare(`SELECT k.id, k.distilled_answer, k.status, k.source_user_id, k.trust_tier,
      EXISTS (SELECT 1 FROM knowledge_items n WHERE n.supersedes_id = k.id AND n.trust_tier = 'admin') AS group_correction
    FROM knowledge_items k
    WHERE k.supersedes_id IS NOT NULL OR
      (k.status = 'superseded' AND EXISTS (SELECT 1 FROM knowledge_items n WHERE n.supersedes_id = k.id))
    ORDER BY k.created_at DESC, k.id LIMIT 2001`).all() as Array<{
      id: string; distilled_answer: string; status: string; source_user_id: number; trust_tier: string; group_correction: number;
    }>;
  const overflow = rows.length > 2000;
  // An explicit subsequent correction may legitimately restore a former value.
  const active = rows.filter(row => row.status === "active");
  const retired = rows.filter(row => row.status === "superseded")
    .map(row => ({ id: row.id, claim: normalizeKnowledgeClaim(row.distilled_answer),
      sourceUserId: row.source_user_id, groupCorrection: row.group_correction === 1 }))
    .filter(row => row.claim && !active.some(current =>
      normalizeKnowledgeClaim(current.distilled_answer) === row.claim
      && (row.groupCorrection ? current.trust_tier === "admin" : current.source_user_id === row.sourceUserId)));
  const find = (text: string, sourceUserId?: number) => {
    const normalized = normalizeKnowledgeClaim(text);
    return retired.find(row => {
      // A member correcting their own entry cannot suppress another person's
      // evidence. Only the existing admin tier can affect unattributed group history.
      if (!row.groupCorrection && row.sourceUserId !== sourceUserId) return false;
      if (normalized === row.claim) return true;
      // Short fragments are too ambiguous for matching inside a historical paragraph.
      if (row.claim.length < 12) return false;
      let offset = normalized.indexOf(row.claim);
      while (offset >= 0) {
        const before = normalized[offset - 1] ?? "";
        const after = normalized[offset + row.claim.length] ?? "";
        if (!/[\p{L}\p{N}_]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after)) return true;
        offset = normalized.indexOf(row.claim, offset + 1);
      }
      return false;
    });
  };
  return {
    containsRetiredClaim: (text, sourceUserId) => overflow || Boolean(find(text, sourceUserId)),
    filterText: (text, sourceUserId) => {
      if (!text) return text;
      if (overflow) return "[Historical evidence unavailable: correction projection limit exceeded.]";
      return text.split(/\r?\n/).map(line => {
        const match = find(line, sourceUserId);
        return match ? `[Historical statement omitted: knowledge:${match.id} was superseded; retrieve current knowledge.]` : line;
      }).join("\n");
    },
  };
}
