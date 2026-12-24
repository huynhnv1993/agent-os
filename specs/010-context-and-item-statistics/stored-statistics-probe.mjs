import fs from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { computeItemStatistics } from "../../dist/ai/item-statistics.js";

const [domain, cutoffDate, days, ...items] = process.argv.slice(2);
if (!domain || !/^[a-z0-9_-]+$/.test(domain)) throw new Error("Expected a domain ID");
const db = new DatabaseSync(new URL(`../../workspace/.bot/domains/${domain}.sqlite`, import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, ""), { readOnly: true });
try {
  const rows = db.prepare("SELECT id, domain, entity_key, obs_date, metrics_json, source_url, validated, created_at FROM domain_observations WHERE domain = ? AND entity_key = ? AND validated = 1 ORDER BY obs_date").all(domain, "default");
  const observations = rows.map(r => ({ id: r.id, domain: r.domain, entityKey: r.entity_key, obsDate: r.obs_date, metrics: JSON.parse(r.metrics_json), sourceUrl: r.source_url ?? undefined, validated: r.validated === 1, createdAt: r.created_at }));
  const result = computeItemStatistics(observations, { items, windowDays: Number(days), cutoffDate });
  const report = { at: new Date().toISOString(), readOnly: true, source: "existing structured database; no fresh external corroboration", domain, storedRows: rows.length, result };
  await fs.writeFile(new URL("stored-statistics-probe.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ ...report, result: { ...result, sourceUrls: [...new Set(result.sourceUrls.map(url => new URL(url).hostname))] } }));
} finally { db.close(); }
