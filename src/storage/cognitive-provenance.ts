import type { DatabaseSync } from "node:sqlite";
import type { CognitiveAssetRecord } from "./cognitive-schema.js";

export interface ProvenanceSource { target: number | "vault"; id: string; version: number }

/** Additive, idempotent migration. A failed DDL statement rolls back the whole version. */
export function initProvenance(db: DatabaseSync): void {
  db.exec("SAVEPOINT cognitive_provenance_v1");
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS cognitive_provenance_migrations (version INTEGER PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS cognitive_provenance (
        asset_id TEXT NOT NULL, asset_version INTEGER NOT NULL,
        source_target TEXT NOT NULL, source_id TEXT NOT NULL, source_version INTEGER NOT NULL,
        PRIMARY KEY (asset_id, asset_version, source_target, source_id));
      INSERT OR IGNORE INTO cognitive_provenance_migrations VALUES (1);
      RELEASE cognitive_provenance_v1;`);
  } catch (error) {
    db.exec("ROLLBACK TO cognitive_provenance_v1; RELEASE cognitive_provenance_v1");
    throw error;
  }
}

export function readProvenance(db: DatabaseSync, asset: Pick<CognitiveAssetRecord, "id" | "version">): ProvenanceSource[] {
  const rows = db.prepare(`SELECT source_target, source_id, source_version FROM cognitive_provenance
    WHERE asset_id = ? AND asset_version = ?`).all(asset.id, asset.version) as Array<{
      source_target: string; source_id: string; source_version: number;
    }>;
  return rows.map(row => ({ target: row.source_target === "vault" ? "vault" : Number(row.source_target),
    id: row.source_id, version: row.source_version }));
}

/** Server-only links; never part of an asset DTO or prompt. */
export function writeProvenance(db: DatabaseSync, asset: Pick<CognitiveAssetRecord, "id" | "version">,
  sources: readonly ProvenanceSource[]): void {
  db.exec("SAVEPOINT cognitive_provenance_write");
  try {
    for (const source of sources) db.prepare(`INSERT OR IGNORE INTO cognitive_provenance
      (asset_id, asset_version, source_target, source_id, source_version) VALUES (?, ?, ?, ?, ?)`)
      .run(asset.id, asset.version, String(source.target), source.id, source.version);
    db.exec("RELEASE cognitive_provenance_write");
  } catch (error) {
    db.exec("ROLLBACK TO cognitive_provenance_write; RELEASE cognitive_provenance_write");
    throw error;
  }
}
