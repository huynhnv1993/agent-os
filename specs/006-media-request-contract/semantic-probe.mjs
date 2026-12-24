// Configured-model contract evaluation. Synthetic names only; no Telegram or executor calls.
import fs from "node:fs/promises";
import dotenv from "dotenv";
import os from "node:os";
import path from "node:path";
import { OpenAiCompatibleChatProvider } from "../../dist/ai/openai-chat-provider.js";
import { buildAgentRequest } from "../../dist/ai/prompt-builder.js";
import { parseAiEnvelope } from "../../dist/ai/action-schema.js";
import { resolveMediaRequest } from "../../dist/ai/media-request.js";
import { SandboxFs } from "../../dist/security/sandbox-fs.js";
import { GroupMemoryDb } from "../../dist/storage/group-memory-db.js";
import { EntityGraphStore } from "../../dist/storage/entity-graph.js";

const env = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
if (env.AI_CLI_PROVIDER !== "openai-compatible") throw new Error("Probe requires the configured OpenAI-compatible adapter.");
const provider = new OpenAiCompatibleChatProvider({ baseUrl: env.OPENAI_BASE_URL, apiKey: env.OPENAI_API_KEY, model: env.OPENAI_CHAT_MODEL, timeoutMs: 45000 });
const fixtureDir = await fs.mkdtemp(path.join(os.tmpdir(), "media-semantic-"));
const sandbox = new SandboxFs(fixtureDir);
await sandbox.ensureRoot();
const db = new GroupMemoryDb(sandbox);
const graph = new EntityGraphStore(db);
graph.upsertPersonEntity(-100, { userId: 202, displayName: "Niko Sol", username: "niko_fixture", extraAliases: ["Kite"] });
graph.upsertPersonEntity(-100, { userId: 303, displayName: "Mira Vale", username: "mira_fixture" });
const cases = [
  { id: "face", prompt: "cho tôi ảnh khuôn mặt Niko", face: true, subject: true },
  { id: "role-correction", prompt: "ảnh mặt Niko chứ không phải ảnh Niko đăng", face: true, subject: true },
  { id: "sender", prompt: "tìm lại ảnh do Niko đăng trong nhóm", face: false, subject: false, sender: true },
  { id: "alias", prompt: "tìm ảnh chân dung Kite giúp tôi", face: true, subject: true },
  { id: "contextual-correction", prompt: "ý tôi là khuôn mặt người đó cơ mà", face: true, subject: true,
    recent: [{ speaker: "User", text: "cho tôi ảnh Niko" }, { speaker: "Bot", text: "Đã tìm ảnh do Niko đăng." }] },
  { id: "explicit-exclusion", prompt: "tìm ảnh có mặt Niko nhưng loại ảnh do Niko đăng", face: false, subject: true, exclude: true },
];
const results = [];
for (const c of cases) {
  const request = buildAgentRequest({ botWakeName: "Test Bot", rulesMarkdown: "", memoryMarkdown: "", callerName: "Tester", callerIsAdmin: true,
    allowActions: true, userPrompt: c.prompt, contextBudget: "standard", recentTurns: c.recent,
    groupMembersSummary: "@niko_fixture: Niko Sol, nickname Kite. @mira_fixture: Mira Vale. Các tên này là dữ liệu thử nghiệm." });
  const generated = await provider.generate(request.prompt, request.context);
  const envelope = parseAiEnvelope(generated.text);
  const action = envelope.actions.find(a => a.type === "find_media");
  const contract = action?.request;
  const resolved = contract ? resolveMediaRequest(contract, -100, 101, graph) : null;
  const passed = Boolean(contract && contract.outputKind === (c.face ? "face" : "original")
    && resolved.unresolved.length === 0
    && (c.subject ? resolved.subjectUserIds.length === 1 && resolved.subjectUserIds[0] === 202 : resolved.subjectUserIds.length === 0)
    && (c.sender ? resolved.senderUserId === 202 : resolved.senderUserId === undefined)
    && (c.exclude ? resolved.excludedSenderUserIds.includes(202) : !resolved.excludedSenderUserIds.length));
  const result = { id: c.id, passed, durationMs: generated.durationMs, actions: envelope.actions.map(a => a.type), contract: contract ?? null };
  results.push(result);
  console.log(JSON.stringify(result));
}
const report = { checkedAt: new Date().toISOString(), model: env.OPENAI_CHAT_MODEL, passed: results.every(r => r.passed), count: results.length,
  externalPosts: 0, results, limitation: "Six synthetic semantic-planning probes, not biometric accuracy or live Telegram end-to-end evidence." };
await fs.writeFile(new URL("semantic-probe.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
db.closeAll();
await fs.rm(fixtureDir, { recursive: true, force: true });
if (!report.passed) process.exitCode = 1;
