import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeVietnameseSearchText } from "../shared/text-vector.js";
import type { GroupMemoryDb } from "./group-memory-db.js";
import type { GroupMemberRecord } from "./member-roster.js";

export interface GroupEntityRecord {
  id: string;
  kind: "person" | "project" | "topic";
  canonicalName: string;
  telegramUserId?: number | undefined;
  username?: string | undefined;
  aliases: string[];
  updatedAt: string;
}

export interface EntityResolutionMatch {
  entity: GroupEntityRecord;
  matchedAlias: string;
}

function isValidEntityAliasNorm(norm: string): boolean {
  if (norm.length < 2 || GENERIC_ALIAS_STOPWORDS.has(norm)) return false;
  // Require at least 2 alphanumeric ASCII characters (blocks emoji-only tokens like "⚡️", "💎" and punctuation)
  const alnumCount = (norm.match(/[a-z0-9]/g) ?? []).length;
  if (alnumCount < 2) return false;
  // Reject pure numeric tokens
  if (/^\d+$/.test(norm)) return false;
  return true;
}

const GENERIC_ALIAS_STOPWORDS = new Set([
  "anh",
  "em",
  "chi",
  "ban",
  "minh",
  "toi",
  "nhom",
  "team",
  "bot",
  "nguoi",
  "nay",
  "kia",
  "ong",
  "ba",
  "sep",
  "admin",
  "member",
  "owner",
  "user",
  "nguyen",
  "tran",
  "le",
  "pham",
  "hoang",
  "vu", // keep only if explicitly paired, wait: "vu" is a real first name in VN! So do NOT ban "vu"!
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Remove "vu" from generic stopwords because it's a real Vietnamese given name (Vu Tran)
GENERIC_ALIAS_STOPWORDS.delete("vu");

/**
 * Lightweight Per-Group SQLite Entity Alias Graph (ADR v9 Package 2):
 * Unifies `telegram_user_id` <-> `@username` <-> `displayName` <-> nicknames (e.g. "chủ tịt" -> @vuta19)
 * right inside `memory.sqlite` (<1ms SQLite lookup, zero external graph DB).
 */
export class EntityGraphStore {
  private readonly memoryDb: GroupMemoryDb;
  private readonly initializedChats = new Set<number>();
  private readonly lastSyncHashByChat = new Map<number, string>();

  constructor(memoryDb: GroupMemoryDb) {
    this.memoryDb = memoryDb;
  }

  private getDb(chatId: number): DatabaseSync {
    const db = this.memoryDb.getGroupDatabase(chatId);
    if (!this.initializedChats.has(chatId)) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS group_entities (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL DEFAULT 'person',
          canonical_name TEXT NOT NULL,
          telegram_user_id INTEGER,
          username TEXT,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_group_entities_uid
          ON group_entities(telegram_user_id) WHERE telegram_user_id IS NOT NULL;
        CREATE TABLE IF NOT EXISTS group_entity_aliases (
          alias_norm TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          raw_alias TEXT NOT NULL,
          source TEXT NOT NULL DEFAULT 'roster',
          confidence REAL NOT NULL DEFAULT 0.9,
          created_at TEXT NOT NULL,
          PRIMARY KEY (alias_norm, entity_id)
        );
        CREATE INDEX IF NOT EXISTS idx_entity_aliases_norm ON group_entity_aliases(alias_norm);
      `);
      this.initializedChats.add(chatId);
    }
    return db;
  }

  public upsertPersonEntity(
    chatId: number,
    input: {
      userId: number;
      username?: string | undefined;
      displayName: string;
      extraAliases?: string[] | undefined;
      source?: string | undefined;
    },
  ): string {
    const db = this.getDb(chatId);
    const entityId = `user:${input.userId}`;
    const cleanUser = input.username?.replace(/^@+/, "").trim() || null;
    const canonical = input.displayName.trim() || (cleanUser ? `@${cleanUser}` : entityId);
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO group_entities (id, kind, canonical_name, telegram_user_id, username, updated_at)
       VALUES (?, 'person', ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         canonical_name = excluded.canonical_name,
         username = COALESCE(excluded.username, group_entities.username),
         updated_at = excluded.updated_at`,
    ).run(entityId, canonical, input.userId, cleanUser, now);

    const aliasCandidates: Array<{ raw: string; source: string; conf: number }> = [];
    if (cleanUser) {
      aliasCandidates.push({ raw: `@${cleanUser}`, source: "roster", conf: 1.0 });
      aliasCandidates.push({ raw: cleanUser, source: "roster", conf: 1.0 });
    }
    if (canonical) {
      aliasCandidates.push({ raw: canonical, source: "roster", conf: 0.95 });
      // Add individual Vietnamese given-name tokens (2+ chars, excluding common surnames/stopwords)
      const tokens = normalizeVietnameseSearchText(canonical).split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        if (tok.length >= 2 && !GENERIC_ALIAS_STOPWORDS.has(tok)) {
          aliasCandidates.push({ raw: tok, source: "roster_token", conf: 0.78 });
        }
      }
    }
    for (const extra of input.extraAliases ?? []) {
      const trimmed = extra.trim();
      if (trimmed.length >= 2) {
        aliasCandidates.push({ raw: trimmed, source: input.source ?? "memory", conf: 0.95 });
      }
    }

    const insertAlias = db.prepare(
      `INSERT INTO group_entity_aliases (alias_norm, entity_id, raw_alias, source, confidence, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(alias_norm, entity_id) DO UPDATE SET
         confidence = MAX(group_entity_aliases.confidence, excluded.confidence),
         raw_alias = excluded.raw_alias`,
    );

    for (const cand of aliasCandidates) {
      const norm = normalizeVietnameseSearchText(cand.raw).replace(/^@+/, "").trim();
      if (!isValidEntityAliasNorm(norm)) continue;
      insertAlias.run(norm, entityId, cand.raw.slice(0, 80), cand.source, cand.conf, now);
    }

    return entityId;
  }

  public addAliasByUsername(
    chatId: number,
    username: string,
    alias: string,
    source = "memory",
  ): boolean {
    const db = this.getDb(chatId);
    const cleanUser = username.replace(/^@+/, "").trim().toLowerCase();
    const aliasNorm = normalizeVietnameseSearchText(alias).replace(/^@+/, "").trim();
    if (!cleanUser || !isValidEntityAliasNorm(aliasNorm)) return false;

    const row = db
      .prepare("SELECT id FROM group_entities WHERE LOWER(username) = ? LIMIT 1")
      .get(cleanUser) as { id: string } | undefined;
    if (!row) return false;

    db.prepare(
      `INSERT INTO group_entity_aliases (alias_norm, entity_id, raw_alias, source, confidence, created_at)
       VALUES (?, ?, ?, ?, 0.96, ?)
       ON CONFLICT(alias_norm, entity_id) DO UPDATE SET
         confidence = MAX(group_entity_aliases.confidence, 0.96),
         raw_alias = excluded.raw_alias`,
    ).run(aliasNorm, row.id, alias.trim().slice(0, 80), source, new Date().toISOString());
    return true;
  }

  /**
   * Synchronizes human group members + extracts explicit nickname declarations from `MEMORY.md`
   * (e.g., `"Chủ tịt của nhóm là @vuta19"` -> alias `"chu tit"` -> `user:7918247934`).
   */
  public syncFromRosterAndMemory(
    chatId: number,
    members: GroupMemberRecord[],
    memoryMarkdown?: string,
  ): number {
    // v16.1 Write-Amplification Guard: hash (roster + MEMORY.md) and skip redundant SQLite upserts (0ms, 0 WAL writes!)
    const fingerprintInput = `${members.map((m) => `${m.userId}|${m.username ?? ""}|${m.displayName}`).join("\n")}\n---\n${memoryMarkdown ?? ""}`;
    const fingerprint = crypto.createHash("sha256").update(fingerprintInput).digest("hex");
    if (this.lastSyncHashByChat.get(chatId) === fingerprint) {
      return 0;
    }

    for (const m of members) {
      this.upsertPersonEntity(chatId, {
        userId: m.userId,
        username: m.username,
        displayName: m.displayName,
      });
    }

    let extraCount = 0;
    if (memoryMarkdown) {
      const lines = memoryMarkdown.split(/\r?\n/);
      // Match patterns like: "Chủ tịt của nhóm là @vuta19", "Biệt danh của @hungnq1108 là sếp Hưng", "@vuta19 là chủ tịt"
      const patterns: ReadonlyArray<{ re: RegExp; aliasGroup: number; userGroup: number }> = [
        {
          re: /(?:^|\]\s*)([A-Za-zÀ-ỹ0-9\s]{2,36}?)\s+(?:cua\s+nhom\s+|của\s+nhóm\s+)?(?:la|là)\s+@([a-zA-Z0-9_]{3,32})\b/i,
          aliasGroup: 1,
          userGroup: 2,
        },
        {
          re: /@([a-zA-Z0-9_]{3,32})\s+(?:la|là|co\s+biet\s+danh\s+la|có\s+biệt\s+danh\s+là)\s+([A-Za-zÀ-ỹ0-9\s]{2,36})(?:[.,;!\n]|$)/i,
          aliasGroup: 2,
          userGroup: 1,
        },
      ];
      for (const line of lines) {
        const cleaned = line.replace(/^-\s*(?:\[[^\]]+\]\s*)+/, "").trim();
        if (!cleaned) continue;
        for (const p of patterns) {
          const m = p.re.exec(cleaned);
          if (m) {
            const rawAlias = (m[p.aliasGroup] ?? "").trim();
            const rawUser = (m[p.userGroup] ?? "").trim();
            if (rawAlias && rawUser && this.addAliasByUsername(chatId, rawUser, rawAlias, "memory_md")) {
              extraCount += 1;
            }
          }
        }
      }
    }
    this.lastSyncHashByChat.set(chatId, fingerprint);
    return members.length + extraCount;
  }

  public listEntities(chatId: number): GroupEntityRecord[] {
    const db = this.getDb(chatId);
    const entities = db
      .prepare(
        `SELECT id, kind, canonical_name, telegram_user_id, username, updated_at
         FROM group_entities
         ORDER BY updated_at DESC`,
      )
      .all() as Array<{
      id: string;
      kind: "person" | "project" | "topic";
      canonical_name: string;
      telegram_user_id: number | null;
      username: string | null;
      updated_at: string;
    }>;

    const aliasRows = db
      .prepare("SELECT entity_id, raw_alias FROM group_entity_aliases ORDER BY confidence DESC")
      .all() as Array<{ entity_id: string; raw_alias: string }>;

    const aliasMap = new Map<string, string[]>();
    for (const a of aliasRows) {
      const list = aliasMap.get(a.entity_id) ?? [];
      list.push(a.raw_alias);
      aliasMap.set(a.entity_id, list);
    }

    return entities.map((e) => ({
      id: e.id,
      kind: e.kind,
      canonicalName: e.canonical_name,
      telegramUserId: e.telegram_user_id ?? undefined,
      username: e.username ?? undefined,
      aliases: aliasMap.get(e.id) ?? [],
      updatedAt: e.updated_at,
    }));
  }

  /**
   * Resolves all known group entities referenced anywhere in `text` via exact boundary
   * alias matching (handles multi-word nicknames like "chủ tịt" as well as "@vuta19" or "Nhật").
   */
  public resolveEntitiesInText(chatId: number, text: string): EntityResolutionMatch[] {
    const normText = normalizeVietnameseSearchText(text);
    if (normText.length < 2) return [];

    const db = this.getDb(chatId);
    const rows = db
      .prepare(
        `SELECT a.alias_norm, a.raw_alias, a.confidence,
                e.id, e.kind, e.canonical_name, e.telegram_user_id, e.username, e.updated_at
         FROM group_entity_aliases a
         JOIN group_entities e ON e.id = a.entity_id
         ORDER BY LENGTH(a.alias_norm) DESC, a.confidence DESC`,
      )
      .all() as Array<{
      alias_norm: string;
      raw_alias: string;
      confidence: number;
      id: string;
      kind: "person" | "project" | "topic";
      canonical_name: string;
      telegram_user_id: number | null;
      username: string | null;
      updated_at: string;
    }>;

    const matchedByEntity = new Map<string, EntityResolutionMatch>();
    for (const r of rows) {
      if (matchedByEntity.has(r.id)) continue;
      if (r.alias_norm.length < 2) continue;
      const re = new RegExp(`(?:^|[^a-z0-9_])${escapeRegExp(r.alias_norm)}(?:$|[^a-z0-9_])`, "i");
      if (re.test(normText)) {
        matchedByEntity.set(r.id, {
          matchedAlias: r.raw_alias,
          entity: {
            id: r.id,
            kind: r.kind,
            canonicalName: r.canonical_name,
            telegramUserId: r.telegram_user_id ?? undefined,
            username: r.username ?? undefined,
            aliases: [r.raw_alias],
            updatedAt: r.updated_at,
          },
        });
      }
    }

    return Array.from(matchedByEntity.values());
  }

  /**
   * Zero-ms Query Expansion: appends canonical names & `@usernames` of any referenced
   * aliases/nicknames so both BM25 FTS5 and dense cosine search bridge alias gaps
   * (e.g. `"chủ tịt bàn gì"` -> `"chủ tịt bàn gì Vu Tran @vuta19"`).
   */
  public expandQueryWithEntities(
    chatId: number,
    query: string,
  ): { expandedQuery: string; matchedUserIds: number[]; matchedEntities: EntityResolutionMatch[] } {
    const matchedEntities = this.resolveEntitiesInText(chatId, query);
    if (matchedEntities.length === 0) {
      return { expandedQuery: query, matchedUserIds: [], matchedEntities: [] };
    }

    const extraTokens = new Set<string>();
    const matchedUserIds: number[] = [];
    const normOrig = normalizeVietnameseSearchText(query);

    for (const m of matchedEntities) {
      if (m.entity.telegramUserId !== undefined) {
        matchedUserIds.push(m.entity.telegramUserId);
      }
      if (m.entity.username) {
        const normU = normalizeVietnameseSearchText(m.entity.username);
        if (!normOrig.includes(normU)) {
          extraTokens.add(`@${m.entity.username}`);
        }
      }
      const normCanon = normalizeVietnameseSearchText(m.entity.canonicalName);
      if (normCanon && !normOrig.includes(normCanon)) {
        extraTokens.add(m.entity.canonicalName);
      }
    }

    const suffix = Array.from(extraTokens).join(" ");
    return {
      expandedQuery: suffix ? `${query} ${suffix}` : query,
      matchedUserIds: Array.from(new Set(matchedUserIds)),
      matchedEntities,
    };
  }
}
