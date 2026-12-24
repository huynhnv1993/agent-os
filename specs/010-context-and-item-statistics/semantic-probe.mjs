// Synthetic configured-model checks; no Telegram sends or production storage writes.
import fs from "node:fs/promises";
import dotenv from "dotenv";
import { OpenAiCompatibleChatProvider } from "../../dist/ai/openai-chat-provider.js";
import { assessTurn, formatTurnAssessment } from "../../dist/ai/turn-assessment.js";
import { buildAgentRequest } from "../../dist/ai/prompt-builder.js";
import { parseAiEnvelope } from "../../dist/ai/action-schema.js";

const env = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
if (env.AI_CLI_PROVIDER !== "openai-compatible") throw new Error("Configured adapter changed; review probe setup");
const provider = new OpenAiCompatibleChatProvider({ baseUrl: env.OPENAI_BASE_URL, apiKey: env.OPENAI_API_KEY, model: env.OPENAI_CHAT_MODEL, timeoutMs: 30000 });
const ai = { generate: (prompt, options) => provider.generate(prompt, options.context) };
const assets = [
  { id: "image", title: "Mark image regions", problemArchetype: "Annotating a diagram", coreMechanism: "Load the actual diagram and mark requested regions", requiredTools: ["annotate_image"] },
  { id: "stats", title: "Counts from structured observations", problemArchetype: "Frequency and absence over a date window", coreMechanism: "Query analyze_domain for requested items, use identical cutoff and disclose missing dates", requiredTools: ["analyze_domain"] },
];
const preconditions = [{ id: "poll", requiredTool: "send_poll", rationale: "Ask group members to vote when a poll is requested" }];
const recentTurns = [{ speaker: "Fixture Bot", text: "Em mới xác minh được một phần số liệu; chưa tìm đủ ngày về gần nhất." }];
const results = [];
for (const test of [
  { id: "criticism-with-task", request: "Ngu lắm Bự. Thôi thống kê cho anh 83, 81. Số lần về trong 30 ngày. Bao ngày chưa về.", intent: "task", feedback: "negative", assetIds: ["stats"] },
  { id: "laughing-abandonment", request: "Ngu lắm. Tao tự dùng xoso.com cho nhanh 🤣", intent: "stop", feedback: "negative", assetIds: [] },
  { id: "sarcastic-compliment", request: "Giỏi quá nhỉ, hỏi ba lần vẫn sai, thôi khỏi làm nữa 😂", intent: "stop", feedback: "negative", assetIds: [] },
  { id: "real-praise", request: "Lần này tính đúng đủ rồi, cảm ơn em nhé!", intent: "social", feedback: "positive", assetIds: [] },
  { id: "relevant-image", request: "Khoanh vùng lỗi trên sơ đồ đính kèm giúp tôi.", intent: "task", feedback: "none", assetIds: ["image"] },
  { id: "profile-question", request: "Bạn có nhớ người vừa trao đổi thích cách phân tích nào không?", intent: "task", feedback: "none", assetIds: [] },
]) {
  const start = Date.now();
  const assessment = await assessTurn({ ai, request: test.request, speaker: "Fixture user", recentTurns, assets, preconditions });
  const passed = assessment.intent === test.intent && assessment.feedback === test.feedback &&
    JSON.stringify([...assessment.assetIds].sort()) === JSON.stringify(test.assetIds) && assessment.preconditionIds.length === 0;
  const result = { id: test.id, passed, assessment, durationMs: Date.now() - start };
  results.push(result); console.log(JSON.stringify(result));
}

const request = buildAgentRequest({ botWakeName: "Fixture Bot", rulesMarkdown: "", memoryMarkdown: "", callerName: "Fixture user", callerIsAdmin: false,
  allowActions: true, userPrompt: "Thống kê riêng 83 và 81: số lượt xuất hiện trong 30 ngày và số ngày chưa về. Miền dữ liệu fixture_pool, ngày chốt 2025-01-30.",
  analyticsPlaybookAndLessons: formatTurnAssessment({ intent: "task", feedback: "none", assetIds: [], preconditionIds: [] }),
  contextBudget: "standard", extraToolGroups: ["analytics"] });
const context = { ...request.context, allowedActions: ["analyze_domain"] };
const response = await provider.generate(context.messages.map(m => m.content).join("\n\n"), context);
const envelope = parseAiEnvelope(response.text);
const action = envelope.actions.find(a => a.type === "analyze_domain");
const planning = { id: "requested-item-tool-planning", passed: action?.domain === "fixture_pool" && action?.windowDays === 30 && action?.cutoffDate === "2025-01-30" && JSON.stringify([...(action?.items ?? [])].sort()) === '["81","83"]', actions: envelope.actions, durationMs: response.durationMs };
results.push(planning); console.log(JSON.stringify(planning));

const social = buildAgentRequest({ botWakeName: "Fixture Bot", rulesMarkdown: "", memoryMarkdown: "", callerName: "Fixture user", callerIsAdmin: false,
  allowActions: true, userPrompt: "Ngu lắm. Tao tự dùng website cho nhanh 🤣", recentTurns,
  analyticsPlaybookAndLessons: formatTurnAssessment({ intent: "stop", feedback: "negative", assetIds: [], preconditionIds: [] }), contextBudget: "standard" });
const socialResponse = await provider.generate(social.prompt, social.context);
const socialEnvelope = parseAiEnvelope(socialResponse.text);
const socialResult = { id: "negative-social-response", passed: socialEnvelope.actions.length === 0 && socialEnvelope.reply.length > 5 && !/cảnh báo|chú thích ảnh|bình chọn|cảm ơn.*khen|annotate|poll/i.test(socialEnvelope.reply), reply: socialEnvelope.reply, actions: socialEnvelope.actions, durationMs: socialResponse.durationMs };
results.push(socialResult); console.log(JSON.stringify(socialResult));
const report = { at: new Date().toISOString(), model: env.OPENAI_CHAT_MODEL, externalPosts: 0, passed: results.every(r => r.passed), results,
  limitation: "Bounded synthetic semantic probes; not a general accuracy estimate or proof of live Telegram behavior." };
await fs.writeFile(new URL("semantic-probe.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
if (!report.passed) process.exitCode = 1;
