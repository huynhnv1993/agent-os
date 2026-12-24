import type { DatabaseSync } from "node:sqlite";

/** Same Telegram ID is identity evidence; names and avatars are never join keys. */
export function readMemberBranch(db: DatabaseSync, userId: number) {
  const row = db.prepare(`SELECT p.user_id, COALESCE(m.display_name,
    (SELECT speaker FROM interactions WHERE user_id=p.user_id ORDER BY seq DESC LIMIT 1),'') AS display_name,
    m.profile_json, m.last_analyzed_at, COALESCE(m.total_analyzed,0) AS analyzed,
    (SELECT COUNT(*) FROM interactions WHERE user_id=p.user_id) AS interactions
    FROM (SELECT user_id FROM member_insights UNION SELECT user_id FROM interactions) p
    LEFT JOIN member_insights m ON m.user_id=p.user_id
    WHERE p.user_id=? AND COALESCE(m.opt_out,0)=0`).get(userId);
  if (!row) return null;
  let profile: Record<string, unknown> | null = null;
  try { const value: unknown = JSON.parse(String(row.profile_json));
    if (value && typeof value === "object" && !Array.isArray(value)) profile = value as Record<string, unknown>;
  } catch { /* Corrupt profile stays unavailable; membership is still factual. */ }
  return { userId, displayName: String(row.display_name), interactions: Number(row.interactions),
    analyzed: Number(row.analyzed), lastAnalyzedAt: row.last_analyzed_at,
    profile: profile ? { communicationStyle: profile.communicationStyle, interests: profile.interests, stats: profile.stats } : null };
}

/** Archive ownership is group-access evidence, never proof of present membership. */
export function readMemberEvidence(db: DatabaseSync | null, userId: number, accountOwner: boolean, archiveSender = false) {
  if (db?.prepare("SELECT 1 FROM member_insights WHERE user_id=? AND opt_out=1").get(userId)) return null;
  const branch = db ? readMemberBranch(db, userId) : null;
  if (!branch && !accountOwner && !archiveSender) return null;
  return { ...(branch ?? { userId, displayName: accountOwner ? "Tài khoản thu thập" : "Chưa đồng bộ tên", interactions: 0,
    analyzed: 0, lastAnalyzedAt: null, profile: null }), accountOwner, membership: "unknown" as const };
}
