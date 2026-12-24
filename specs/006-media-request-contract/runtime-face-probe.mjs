// Execute inside the deployed container. Reads the latest failed media request and existing databases.
// No Telegram API: delivery and consent-card transport are captured locally, never sent.
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";

const appRoot = process.env.APP_ROOT ?? "/app";
const root = process.env.SANDBOX_ROOT ?? path.join(appRoot, "workspace");
const moduleAt = file => import(pathToFileURL(path.join(appRoot, "dist", file)).href);
const { SandboxFs } = await moduleAt("security/sandbox-fs.js");
const { MediaMemoryStore } = await moduleAt("storage/media-memory.js");
const { GlobalFaceStore } = await moduleAt("storage/face-store.js");
const { KnowledgeStore } = await moduleAt("storage/knowledge-store.js");
const { LocalFaceIdService } = await moduleAt("ai/local-face-id.js");
const { handleMediaPublishAction } = await moduleAt("telegram/actions/media-publish-action.js");
const auditRows = (await fs.readFile(path.join(root, ".bot/audit.jsonl"), "utf8")).trim().split("\n").map(line => JSON.parse(line));
const incident = auditRows.findLast(row => row.action === "ai:publish_media" && row.status === "error");
if (!incident) throw new Error("No failed media request to replay.");
const detail = JSON.parse(incident.detail);
if (detail.outputKind !== "face") throw new Error("Latest failure is not a face request.");
const disabled = (process.env.DISABLED_GROUP_IDS ?? "").split(",").map(Number);
if (disabled.includes(incident.chatId)) throw new Error("Cannot probe a disabled group.");
const sandbox = new SandboxFs(root);
const db = new DatabaseSync(path.join(root, ".bot/groups", String(incident.chatId).replace("-", "m"), "memory.sqlite"), { readOnly: true });
const media = new MediaMemoryStore({ getGroupDatabase: () => db });
media.getDb = () => db; // Bypass lazy DDL for the read-only diagnostic connection.
const engine = new LocalFaceIdService({ modelPack: process.env.LOCAL_FACE_MODEL ?? "antelopev2", idleDisposeMs: 0 });
const sessionThreads = Number(process.env.FACE_PROBE_THREADS ?? 0);
let sessionLoadMs = 0;
if (sessionThreads > 0) {
  const require = createRequire(path.join(appRoot, "package.json"));
  const ort = require("onnxruntime-node");
  engine.ensureSessions = async () => {
    if (engine.detSession && engine.recSession) return { det: engine.detSession, rec: engine.recSession };
    const at = Date.now();
    const options = { executionProviders: ["cpu"], graphOptimizationLevel: "all", intraOpNumThreads: sessionThreads, interOpNumThreads: 1 };
    const [det, rec] = await Promise.all([
      ort.InferenceSession.create(path.join(engine.cacheDir, engine.pack.detFilename), options),
      ort.InferenceSession.create(path.join(engine.cacheDir, engine.pack.recFilename), options),
    ]);
    engine.detSession = det; engine.recSession = rec;
    sessionLoadMs = Date.now() - at;
    return { det, rec };
  };
}
const faceDb = new DatabaseSync(path.join(root, ".bot/faces.sqlite"), { readOnly: true });
const faces = new GlobalFaceStore(sandbox, ".bot/faces.sqlite", engine.modelId);
faces.db = faceDb; // Same read-only diagnostic boundary; no migrations or enrollment.
const captured = [];
let consentCards = 0;
let pendingConsent = false;
let approveInProbe;
let faceMs = 0;
let detectedFaceCount = 0;
const started = Date.now();
const state = { lines: [], observations: [], isAdmin: true };
const input = { subjects: [], sender: null, outputKind: "face" };
try {
  await handleMediaPublishAction({ type: "publish_media", artifactId: incident.target }, {
    chatId: incident.chatId, userId: incident.userId, botId: 0, isGroupChat: true, role: incident.role, displayName: "Diagnostic replay",
    deadlineMs: Date.now() + 120000,
    mediaTask: { request: { input, subjectUserIds: detail.subjectUserIds, excludedSenderUserIds: [], unresolved: [] },
      candidates: new Set([incident.target]), publicationKeys: new Set() },
    api: { sendPhoto: async () => { throw new Error("External delivery is disabled in this probe."); }, sendMessage: async () => { consentCards++; } },
  }, {
    sandbox, mediaMemory: media, store: new KnowledgeStore(sandbox), audit: { log: async () => {} }, faceStore: faces,
    faceIdEngine: { extractFaces: async source => {
      const at = Date.now();
      const result = await engine.extractFaces(source);
      faceMs = Date.now() - at; detectedFaceCount = result.length;
      return result;
    } },
    faceConsent: { createPendingRequest: request => { pendingConsent = true; approveInProbe = request.onApproved; return { promptText: "Captured consent request", keyboard: {} }; } },
    publisher: { publishPhoto: async (_api, request) => { const image = await sandbox.resolveReadableImage(request.source); captured.push({ bytes: (await fs.stat(image.absolutePath)).size, source: image.relativePath }); } },
  }, state);
  const simulatedApproval = process.argv.includes("--simulate-approval") && Boolean(approveInProbe);
  if (simulatedApproval) await approveInProbe();
  const last = state.observations.at(-1);
  const report = { checkedAt: new Date().toISOString(), durationMs: Date.now() - started, sessionThreads, sessionLoadMs, faceMs, detectedFaceCount, pendingConsent, consentCards,
    capturedOutputs: captured, simulatedApproval, outcome: last?.media?.outcome, detail: last ? JSON.parse(last.output).reason : "No observation", externalPosts: 0,
    passed: last?.media?.outcome === "fulfilled" && captured.length === 1 || last?.media?.outcome === "pending_consent" && pendingConsent };
  console.log(JSON.stringify(report));
  if (!report.passed) process.exitCode = 1;
} finally { await engine.dispose(); db.close(); faceDb.close(); }
