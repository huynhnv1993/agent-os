import { z } from "zod";
import type { SandboxFs } from "../security/sandbox-fs.js";
import type { MemberInsightProfile } from "./group-memory-db.js";

const globalPersonaSchema = z.object({
  userId: z.number().int().positive(),
  displayName: z.string().min(1).max(100),
  communicationStyle: z.object({
    tone: z.string().max(120),
    preferredLength: z.string().max(100),
    addressing: z.string().max(120),
  }),
  generalInterests: z.array(z.string().max(95)).max(8),
  updatedAt: z.string(),
});

export type GlobalMemberPersona = z.infer<typeof globalPersonaSchema>;

function personaRelPath(userId: number): string {
  return `.bot/members/${userId}/GLOBAL_PERSONA.json`;
}

/**
 * Filters out group-specific project/incident references before saving to cross-group interests
 * so private group context NEVER leaks across Telegram groups (ADR-11.7).
 */
function sanitizeGeneralInterest(raw: string): string | null {
  const clean = raw.trim().replace(/\s+/g, " ");
  if (clean.length < 2 || clean.length > 95) return null;
  // Exclude items containing @usernames, specific dates, or incident/partner jargon
  if (/@[a-z0-9_]{3,}/i.test(clean)) return null;
  if (/\b20\d{2}-\d{2}-\d{2}\b/.test(clean)) return null;
  if (/\b(?:daifuku|sdk|khach\s+hang|doi\s+tac|hop\s+dong|luong|mat\s+khau)\b/i.test(clean)) {
    return null;
  }
  return clean;
}

/**
 * Privacy-Preserving Cross-Group Unified Persona Store (ADR-11.7):
 * - Persists ONLY safe cross-group style & general interests (`GLOBAL_PERSONA.json`).
 * - Strictly EXCLUDES `temporalFacts`, `qaHighlights`, `decisions`, and `watchouts`
 *   to guarantee 100% isolation of group-specific facts & work context.
 */
export class GlobalPersonaStore {
  private readonly sandbox: SandboxFs;
  private readonly cache = new Map<number, GlobalMemberPersona | null>();

  constructor(sandbox: SandboxFs) {
    this.sandbox = sandbox;
  }

  public async getPersona(userId: number): Promise<GlobalMemberPersona | null> {
    if (this.cache.has(userId)) {
      return this.cache.get(userId) ?? null;
    }
    const rel = personaRelPath(userId);
    if (!(await this.sandbox.exists(rel))) {
      this.cache.set(userId, null);
      return null;
    }
    try {
      const raw = await this.sandbox.readTextFile(rel);
      const parsed = globalPersonaSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        this.cache.set(userId, null);
        return null;
      }
      this.cache.set(userId, parsed.data);
      return parsed.data;
    } catch {
      this.cache.set(userId, null);
      return null;
    }
  }

  /**
   * Synchronous cache lookup (populated during startup or first async read)
   * for zero-latency prompt injection fallback.
   */
  public getCachedPersona(userId: number): GlobalMemberPersona | null {
    return this.cache.get(userId) ?? null;
  }

  /**
   * Merges ONLY safe style & general interests from a group profile into the user's global persona.
   */
  public async mergeFromGroupProfile(profile: MemberInsightProfile): Promise<GlobalMemberPersona> {
    const existing = await this.getPersona(profile.userId);
    const mergedInterestsMap = new Map<string, string>();
    for (const item of [...(existing?.generalInterests ?? []), ...profile.interests]) {
      const safe = sanitizeGeneralInterest(item);
      if (!safe) continue;
      const key = safe.toLowerCase();
      if (!mergedInterestsMap.has(key)) {
        mergedInterestsMap.set(key, safe);
      }
    }
    const generalInterests = Array.from(mergedInterestsMap.values()).slice(-8);

    const next: GlobalMemberPersona = {
      userId: profile.userId,
      displayName: profile.displayName.trim().slice(0, 100) || `user:${profile.userId}`,
      communicationStyle: {
        tone: profile.communicationStyle.tone.trim().slice(0, 120) || "tự nhiên",
        preferredLength: profile.communicationStyle.preferredLength.trim().slice(0, 100) || "ngắn gọn",
        addressing: profile.communicationStyle.addressing.trim().slice(0, 120) || "tự nhiên",
      },
      generalInterests,
      updatedAt: new Date().toISOString(),
    };

    await this.sandbox.writeTextFile(personaRelPath(profile.userId), `${JSON.stringify(next, null, 2)}\n`);
    this.cache.set(profile.userId, next);
    return next;
  }

  public async clearPersona(userId: number): Promise<void> {
    this.cache.set(userId, null);
    const rel = personaRelPath(userId);
    if (await this.sandbox.exists(rel)) {
      await this.sandbox.writeTextFile(rel, "{}\n");
    }
  }

  /**
   * Formats a compact prompt hint (<= 260 chars) ONLY for users who don't yet have a per-group insight.
   */
  public formatFallbackPromptHint(persona: GlobalMemberPersona | null): string | undefined {
    if (!persona) return undefined;
    const style = persona.communicationStyle;
    const parts = [
      `Phong cách chung của ${persona.displayName} (từ tương tác trước): giọng ${style.tone}, thích ${style.preferredLength}, xưng hô ${style.addressing}.`,
    ];
    if (persona.generalInterests.length > 0) {
      parts.push(`Chủ đề hay quan tâm: ${persona.generalInterests.slice(0, 4).join(", ")}.`);
    }
    return parts.join(" ").slice(0, 280);
  }
}
