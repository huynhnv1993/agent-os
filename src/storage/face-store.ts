import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FaceBox } from "../shared/interfaces.js";
import type { SandboxFs } from "../security/sandbox-fs.js";
import { cosineSimilarityNormalized } from "../shared/text-vector.js";

export interface FaceTemplateRecord {
  id: string;
  userId: number;
  username: string | undefined;
  displayName: string;
  embedding: Float32Array;
  registeredById: number;
  registeredByName: string;
  createdAt: string;
}

export interface RegisteredFaceMemberSummary {
  userId: number;
  username: string | undefined;
  displayName: string;
  sampleCount: number;
  lastUpdatedAt: string;
}

export interface FaceMatchResult {
  userId: number;
  username: string | undefined;
  displayName: string;
  similarity: number;
  confidence: "high" | "borderline" | "candidate";
  margin?: number | undefined;
  sampleCount?: number | undefined;
  bbox: FaceBox;
}

export interface FaceSlotAnalysis {
  index: number; // 1-based left-to-right spatial order
  positionLabel: "bên trái" | "ở giữa" | "bên phải" | "chính giữa";
  bbox: FaceBox;
  match: FaceMatchResult | null;
}

export interface RegisterFaceResult {
  status: "registered" | "collision_blocked" | "duplicate_angle";
  templateId?: string | undefined;
  totalSamplesForUser?: number | undefined;
  duplicateSimilarity?: number | undefined;
  collidingMember?: { userId: number; displayName: string; username?: string | undefined; similarity: number } | undefined;
}

const MAX_TEMPLATES_PER_USER = 5;
export const FACE_MATCH_HIGH_THRESHOLD = 0.48;
export const FACE_MATCH_MARGIN_HIGH_THRESHOLD = 0.43;
export const FACE_MATCH_HIGH_MARGIN = 0.18;
export const FACE_MATCH_BORDERLINE_THRESHOLD = 0.38;
export const FACE_MATCH_CANDIDATE_THRESHOLD = 0.34;
export const FACE_MATCH_CANDIDATE_MARGIN = 0.14;
export const FACE_SPOOF_COLLISION_THRESHOLD = 0.52;
export const FACE_DUPLICATE_ANGLE_THRESHOLD = 0.95;

/**
 * Calibrates raw 512d ArcFace (`antelopev2` Glint360K) cosine similarity into an intuitive
 * human-readable confidence percentage `[0..100]`:
 * - Strangers average ~0.08 (max ~0.28) -> maps to <= 48%
 * - Soft candidates (0.34..0.43) -> 68%..83%
 * - Confirmed matches (0.43..0.50) -> 83%..91%
 * - Strong matches (0.50..0.62) -> 91%..97%
 * - Very strong matches (0.62..0.75+) -> 97%..99%
 */
export function calibrateFaceConfidencePct(cosineSim: number): number {
  const s = Math.max(0, Math.min(1, cosineSim));
  if (s >= 0.92) return 100;
  if (s >= 0.75) return 99;
  const knots: ReadonlyArray<[number, number]> = [
    [0.0, 0],
    [0.25, 40],
    [0.34, 68],
    [0.43, 83],
    [0.5, 91],
    [0.62, 97],
    [0.75, 99],
  ];
  for (let i = 1; i < knots.length; i += 1) {
    const [x0, y0] = knots[i - 1]!;
    const [x1, y1] = knots[i]!;
    if (s <= x1) {
      const t = (s - x0) / Math.max(1e-6, x1 - x0);
      return Math.round(y0 + t * (y1 - y0));
    }
  }
  return 99;
}

function computeNormalizedCentroid(templates: readonly FaceTemplateRecord[]): Float32Array | null {
  if (templates.length < 2) return null;
  const dim = templates[0]!.embedding.length;
  const sum = new Float32Array(dim);
  for (const tpl of templates) {
    if (tpl.embedding.length !== dim) continue;
    for (let i = 0; i < dim; i += 1) {
      sum[i] = sum[i]! + tpl.embedding[i]!;
    }
  }
  let sumSq = 0;
  for (let i = 0; i < dim; i += 1) sumSq += sum[i]! * sum[i]!;
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-12) return null;
  for (let i = 0; i < dim; i += 1) sum[i] = sum[i]! / norm;
  return sum;
}

function float32ToBuffer(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

function bufferToFloat32(buf: Uint8Array): Float32Array {
  const aligned = new Uint8Array(buf.byteLength);
  aligned.set(buf);
  return new Float32Array(aligned.buffer);
}

/**
 * Global Biometric Face Embedding Store (`workspace/.bot/faces.sqlite`):
 * - Indexed globally by Telegram `userId` so one enrollment protects the member across ALL groups & DM.
 * - Stores ONLY 512-dim L2-normalized float32 embeddings (irreversible math vectors — never stores raw face photos).
 * - Multi-template (up to 5 poses/angles per user) with cross-user anti-spoofing collision guard.
 */
export class GlobalFaceStore {
  private readonly dbAbsPath: string;
  private readonly modelId: string;
  private db: DatabaseSync | null = null;
  private cachedTemplates: FaceTemplateRecord[] | null = null;

  constructor(sandbox: SandboxFs, relativeDbPath = ".bot/faces.sqlite", modelId = "antelopev2") {
    this.dbAbsPath = path.resolve(sandbox.rootDir, relativeDbPath);
    this.modelId = modelId;
  }

  private ensureDb(): DatabaseSync {
    if (this.db) return this.db;
    fs.mkdirSync(path.dirname(this.dbAbsPath), { recursive: true });
    const db = new DatabaseSync(this.dbAbsPath);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
    db.exec(`
      CREATE TABLE IF NOT EXISTS face_templates (
        id TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL,
        username TEXT,
        display_name TEXT NOT NULL,
        embedding BLOB NOT NULL,
        registered_by_id INTEGER NOT NULL,
        registered_by_name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        model_id TEXT NOT NULL DEFAULT 'buffalo_sc'
      );
      CREATE INDEX IF NOT EXISTS idx_face_templates_user_id ON face_templates(user_id);
    `);

    // Safe forward migration for existing DBs created before model_id versioning
    const cols = db.prepare("PRAGMA table_info(face_templates)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "model_id")) {
      db.exec("ALTER TABLE face_templates ADD COLUMN model_id TEXT NOT NULL DEFAULT 'buffalo_sc';");
    }
    db.exec("CREATE INDEX IF NOT EXISTS idx_face_templates_model_user ON face_templates(model_id, user_id);");

    this.db = db;
    return db;
  }

  private loadAllTemplates(): FaceTemplateRecord[] {
    if (this.cachedTemplates) return this.cachedTemplates;
    const db = this.ensureDb();
    const rows = db
      .prepare(
        `SELECT id, user_id, username, display_name, embedding, registered_by_id, registered_by_name, created_at
         FROM face_templates
         WHERE model_id = ?
         ORDER BY created_at ASC`,
      )
      .all(this.modelId) as Array<{
      id: string;
      user_id: number;
      username: string | null;
      display_name: string;
      embedding: Uint8Array;
      registered_by_id: number;
      registered_by_name: string;
      created_at: string;
    }>;

    this.cachedTemplates = rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: r.username ?? undefined,
      displayName: r.display_name,
      embedding: bufferToFloat32(r.embedding),
      registeredById: r.registered_by_id,
      registeredByName: r.registered_by_name,
      createdAt: r.created_at,
    }));
    return this.cachedTemplates;
  }

  public hasAnyTemplates(): boolean {
    if (this.cachedTemplates !== null) {
      return this.cachedTemplates.length > 0;
    }
    if (!fs.existsSync(this.dbAbsPath)) {
      return false;
    }
    return this.loadAllTemplates().length > 0;
  }

  public registerTemplate(input: {
    userId: number;
    username?: string | undefined;
    displayName: string;
    embedding: Float32Array;
    registeredById: number;
    registeredByName: string;
    allowOwnerOverrideCollision?: boolean | undefined;
    allowDuplicateAngle?: boolean | undefined;
  }): RegisterFaceResult {
    const all = this.loadAllTemplates();

    // Anti-spoofing guard: block registering a face that closely matches a DIFFERENT member
    if (!input.allowOwnerOverrideCollision) {
      let bestOther: { userId: number; displayName: string; username?: string | undefined; similarity: number } | null = null;
      for (const tpl of all) {
        if (tpl.userId === input.userId) continue;
        const sim = cosineSimilarityNormalized(input.embedding, tpl.embedding);
        if (sim >= FACE_SPOOF_COLLISION_THRESHOLD && (!bestOther || sim > bestOther.similarity)) {
          bestOther = {
            userId: tpl.userId,
            displayName: tpl.displayName,
            username: tpl.username,
            similarity: Number(sim.toFixed(3)),
          };
        }
      }
      if (bestOther) {
        return {
          status: "collision_blocked",
          collidingMember: bestOther,
        };
      }
    }

    const cleanUsername = input.username?.replace(/^@/, "").trim() || null;
    const cleanDisplay = input.displayName.trim() || (cleanUsername ? `@${cleanUsername}` : `user:${input.userId}`);

    // Anti-duplicate angle guard: don't burn one of the 5 slots with a near-identical photo (>= 0.95)
    if (!input.allowDuplicateAngle) {
      const ownTpls = all.filter((t) => t.userId === input.userId);
      let maxOwnSim = -1;
      for (const tpl of ownTpls) {
        const sim = cosineSimilarityNormalized(input.embedding, tpl.embedding);
        if (sim > maxOwnSim) maxOwnSim = sim;
      }
      if (ownTpls.length > 0 && maxOwnSim >= FACE_DUPLICATE_ANGLE_THRESHOLD) {
        // Still keep metadata (username/displayName) fresh if improved
        const db = this.ensureDb();
        db.prepare(
          `UPDATE face_templates SET username = COALESCE(?, username), display_name = ? WHERE user_id = ? AND model_id = ?`,
        ).run(cleanUsername, cleanDisplay, input.userId, this.modelId);
        this.cachedTemplates = null;
        return {
          status: "duplicate_angle",
          totalSamplesForUser: ownTpls.length,
          duplicateSimilarity: Number(maxOwnSim.toFixed(3)),
        };
      }
    }

    const db = this.ensureDb();
    const id = `fc_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO face_templates
       (id, user_id, username, display_name, embedding, registered_by_id, registered_by_name, created_at, model_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.userId,
      cleanUsername,
      cleanDisplay,
      float32ToBuffer(input.embedding),
      input.registeredById,
      input.registeredByName,
      now,
      this.modelId,
    );

    // Keep latest metadata synchronized across this user's templates and cap at MAX_TEMPLATES_PER_USER
    db.prepare(
      `UPDATE face_templates SET username = COALESCE(?, username), display_name = ? WHERE user_id = ? AND model_id = ?`,
    ).run(cleanUsername, cleanDisplay, input.userId, this.modelId);

    const userRows = db
      .prepare("SELECT id FROM face_templates WHERE user_id = ? AND model_id = ? ORDER BY created_at DESC")
      .all(input.userId, this.modelId) as Array<{ id: string }>;

    if (userRows.length > MAX_TEMPLATES_PER_USER) {
      const toDelete = userRows.slice(MAX_TEMPLATES_PER_USER);
      const delStmt = db.prepare("DELETE FROM face_templates WHERE id = ?");
      for (const row of toDelete) {
        delStmt.run(row.id);
      }
    }

    this.cachedTemplates = null;
    const finalCount = Math.min(userRows.length, MAX_TEMPLATES_PER_USER);
    return {
      status: "registered",
      templateId: id,
      totalSamplesForUser: finalCount,
    };
  }

  /**
   * Matches a single detected face against grouped user templates, tracking the margin
   * over the second-best enrolled user to support safe high-margin candidate inference.
   */
  private scoreSingleFace(
    face: { bbox: FaceBox; embedding: Float32Array },
    byUser: Map<number, FaceTemplateRecord[]>,
    highThresh: number,
    borderThresh: number,
    includeBorderline: boolean,
    includeCandidate: boolean,
  ): FaceMatchResult | null {
    interface ScoredUser {
      userId: number;
      tpls: FaceTemplateRecord[];
      effectiveSim: number;
    }

    const scored: ScoredUser[] = [];
    for (const [userId, userTpls] of byUser) {
      let maxSim = -1;
      let supportingHits = 0;
      for (const tpl of userTpls) {
        const sim = cosineSimilarityNormalized(face.embedding, tpl.embedding);
        if (sim > maxSim) maxSim = sim;
        if (sim >= borderThresh) supportingHits += 1;
      }
      // Prototype Centroid comparison stabilizes pose/lighting variance when >= 2 diverse templates exist
      const centroid = computeNormalizedCentroid(userTpls);
      const centroidSim = centroid ? cosineSimilarityNormalized(face.embedding, centroid) : -1;
      const baseSim = Math.max(maxSim, centroidSim);
      // Small multi-angle consensus bonus (+0.02 when >=2 templates agree)
      const effectiveSim = Math.min(1, baseSim + (supportingHits >= 2 ? 0.02 : 0));
      scored.push({ userId, tpls: userTpls, effectiveSim });
    }

    if (scored.length === 0) return null;
    scored.sort((a, b) => b.effectiveSim - a.effectiveSim);
    const top = scored[0]!;
    const secondSim = scored.length >= 2 ? scored[1]!.effectiveSim : null;
    const margin = secondSim !== null ? top.effectiveSim - secondSim : undefined;

    let confidence: "high" | "borderline" | "candidate" | null = null;
    const marginPromotedHigh =
      top.effectiveSim >= FACE_MATCH_MARGIN_HIGH_THRESHOLD &&
      margin !== undefined &&
      margin >= FACE_MATCH_HIGH_MARGIN;

    if (top.effectiveSim >= highThresh || marginPromotedHigh) {
      confidence = "high";
    } else if (includeBorderline && top.effectiveSim >= borderThresh) {
      confidence = "borderline";
    } else if (
      includeCandidate &&
      top.effectiveSim >= FACE_MATCH_CANDIDATE_THRESHOLD &&
      secondSim !== null &&
      top.effectiveSim - secondSim >= FACE_MATCH_CANDIDATE_MARGIN
    ) {
      // Only emit soft candidate when >=2 users exist in DB and top user beats #2 by >= 0.14 margin
      confidence = "candidate";
    }

    if (!confidence) return null;

    const latest = top.tpls[top.tpls.length - 1]!;
    return {
      userId: top.userId,
      username: latest.username,
      displayName: latest.displayName,
      similarity: Number(top.effectiveSim.toFixed(3)),
      confidence,
      ...(margin !== undefined ? { margin: Number(margin.toFixed(3)) } : {}),
      sampleCount: top.tpls.length,
      bbox: face.bbox,
    };
  }

  /**
   * Analyzes ALL detected faces in spatial left-to-right order (`x1` ascending),
   * returning both matched members and unrecognized face slots so the AI knows the exact
   * total number of faces and their positions (`bên trái` / `ở giữa` / `bên phải`).
   */
  public analyzeDetectedFaces(
    detected: Array<{ bbox: FaceBox; embedding: Float32Array }>,
    options?: {
      highThreshold?: number | undefined;
      borderlineThreshold?: number | undefined;
      includeBorderline?: boolean | undefined;
      includeCandidate?: boolean | undefined;
    },
  ): FaceSlotAnalysis[] {
    if (detected.length === 0) return [];
    const sortedFaces = [...detected].sort((a, b) => a.bbox.x1 - b.bbox.x1);
    const templates = this.loadAllTemplates();

    const byUser = new Map<number, FaceTemplateRecord[]>();
    for (const tpl of templates) {
      const list = byUser.get(tpl.userId) ?? [];
      list.push(tpl);
      byUser.set(tpl.userId, list);
    }

    const highThresh = options?.highThreshold ?? FACE_MATCH_HIGH_THRESHOLD;
    const borderThresh = options?.borderlineThreshold ?? FACE_MATCH_BORDERLINE_THRESHOLD;
    const includeBorderline = options?.includeBorderline ?? false;
    const includeCandidate = options?.includeCandidate ?? false;

    const total = sortedFaces.length;
    return sortedFaces.map((face, idx) => {
      const positionLabel: FaceSlotAnalysis["positionLabel"] =
        total === 1
          ? "chính giữa"
          : idx === 0
            ? "bên trái"
            : idx === total - 1
              ? "bên phải"
              : "ở giữa";
      const match =
        byUser.size > 0
          ? this.scoreSingleFace(face, byUser, highThresh, borderThresh, includeBorderline, includeCandidate)
          : null;
      return {
        index: idx + 1,
        positionLabel,
        bbox: face.bbox,
        match,
      };
    });
  }

  /**
   * Matches multiple detected face embeddings against the global member store.
   * Deduplicates by `userId` (keeping the highest similarity per member).
   * Default options remain strictly `high` (`>= 0.48`) for Hard Consent Gates & Reputation Shield.
   */
  public identifyFaces(
    detected: Array<{ bbox: FaceBox; embedding: Float32Array }>,
    options?: {
      highThreshold?: number | undefined;
      borderlineThreshold?: number | undefined;
      includeBorderline?: boolean | undefined;
      includeCandidate?: boolean | undefined;
    },
  ): FaceMatchResult[] {
    if (detected.length === 0) return [];
    const slots = this.analyzeDetectedFaces(detected, options);
    const bestPerUser = new Map<number, FaceMatchResult>();

    for (const slot of slots) {
      if (!slot.match) continue;
      const prev = bestPerUser.get(slot.match.userId);
      if (!prev || slot.match.similarity > prev.similarity) {
        bestPerUser.set(slot.match.userId, slot.match);
      }
    }

    return Array.from(bestPerUser.values()).sort((a, b) => b.similarity - a.similarity);
  }

  public listRegisteredMembers(): RegisteredFaceMemberSummary[] {
    const templates = this.loadAllTemplates();
    const map = new Map<number, RegisteredFaceMemberSummary>();
    for (const tpl of templates) {
      const prev = map.get(tpl.userId);
      if (!prev) {
        map.set(tpl.userId, {
          userId: tpl.userId,
          username: tpl.username,
          displayName: tpl.displayName,
          sampleCount: 1,
          lastUpdatedAt: tpl.createdAt,
        });
      } else {
        prev.sampleCount += 1;
        if (tpl.createdAt > prev.lastUpdatedAt) {
          prev.lastUpdatedAt = tpl.createdAt;
          prev.displayName = tpl.displayName;
          if (tpl.username) prev.username = tpl.username;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) => b.sampleCount - a.sampleCount);
  }

  public clearUserFaces(userId: number): number {
    const db = this.ensureDb();
    const res = db.prepare("DELETE FROM face_templates WHERE user_id = ? AND model_id = ?").run(userId, this.modelId);
    this.cachedTemplates = null;
    return Number(res.changes ?? 0);
  }

  public close(): void {
    if (this.db) {
      try {
        this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } catch {
        // Ignore busy checkpoint during shutdown
      }
      try {
        this.db.close();
      } catch {
        // Ignore close errors
      }
      this.db = null;
    }
    this.cachedTemplates = null;
  }
}
