import { DatabaseSync } from "node:sqlite";
import type { SandboxFs } from "../security/sandbox-fs.js";

export interface MemberRegistration {
  state: "registered" | "not_registered" | "unavailable";
  sampleCount: number;
  lastRegisteredAt: string | null;
}

/** Only call after member/group authorization. Never select biometric vectors. */
export async function readMemberRegistrations(sandbox: SandboxFs, userIds: number[]): Promise<Map<number, MemberRegistration>> {
  const ids = [...new Set(userIds.filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 50);
  const result = new Map<number, MemberRegistration>(ids.map(id => [id, { state: "not_registered", sampleCount: 0, lastRegisteredAt: null }]));
  if (!ids.length) return result;
  let db: DatabaseSync | undefined;
  try {
    if (!await sandbox.exists(".bot/faces.sqlite")) return result;
    db = new DatabaseSync(await sandbox.resolveSafePath(".bot/faces.sqlite"), { readOnly: true });
    db.exec("PRAGMA query_only=ON; PRAGMA busy_timeout=1000");
    const rows = db.prepare(`SELECT user_id, COUNT(*) AS samples, MAX(created_at) AS latest
      FROM face_templates WHERE user_id IN (${ids.map(() => "?").join(",")}) GROUP BY user_id`).all(...ids);
    for (const row of rows) result.set(Number(row.user_id), { state: "registered", sampleCount: Number(row.samples),
      lastRegisteredAt: typeof row.latest === "string" && Number.isFinite(Date.parse(row.latest)) ? row.latest : null });
  } catch {
    for (const id of ids) result.set(id, { state: "unavailable", sampleCount: 0, lastRegisteredAt: null });
  } finally { db?.close(); }
  return result;
}
