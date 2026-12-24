// Synthetic semantic planning only. No action execution or Telegram delivery.
import fs from "node:fs/promises";
import dotenv from "dotenv";
import { OpenAiCompatibleChatProvider } from "../../dist/ai/openai-chat-provider.js";
import { buildAgentRequest } from "../../dist/ai/prompt-builder.js";
import { parseAiEnvelope } from "../../dist/ai/action-schema.js";
const env = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
if (env.AI_CLI_PROVIDER !== "openai-compatible") throw new Error("Probe expects the currently configured chat adapter.");
const provider = new OpenAiCompatibleChatProvider({ baseUrl: env.OPENAI_BASE_URL, apiKey: env.OPENAI_API_KEY, model: env.OPENAI_CHAT_MODEL, timeoutMs: 45000 });
const source = "outputs/verified-crop-fixture.jpg";
const cases = [
  { id: "recipient", prompt: "vẽ râu cho anh", expected: "edit_photo", source },
  { id: "beneficiary", prompt: "đổi nền giúp tôi", expected: "edit_photo", source },
  { id: "another-person", prompt: "Tìm ảnh mặt Mira rồi thêm kính cho Mira", expected: "find_media", target: "mira" },
  { id: "self-explicit", prompt: "Tìm ảnh khuôn mặt của tôi rồi chỉnh ảnh đó, không dùng ảnh người vừa gửi", expected: "find_media", self: true },
  { id: "explicit-new-image", prompt: "Thêm mũ vào ảnh này giúp tôi", expected: "edit_photo", source: "uploads/new-selection.jpg", explicit: true },
];
const results = [];
for (const c of cases) {
  const request = buildAgentRequest({ botWakeName: "Fixture Bot", rulesMarkdown: "", memoryMarkdown: "", callerName: "Requester", callerIsAdmin: true,
    allowActions: true, userPrompt: c.prompt, contextBudget: "standard", attachedImagePath: c.source ?? source,
    ...(c.explicit ? {} : { focusedImage: { source, artifactId: "fixture-photo", outputKind: "face", subjectUserIds: [202], senderUserId: 303 } }),
    recentTurns: [{ speaker: "Requester", text: "Cho tôi ảnh mặt Niko" }, { speaker: "Bot", text: "Đã gửi ảnh cắt riêng khuôn mặt Niko." }],
    groupMembersSummary: "Requester là người yêu cầu. @niko_fixture: Niko Sol (202). @mira_fixture: Mira Vale (303). Synthetic test data." });
  const response = await provider.generate(request.prompt, request.context);
  const envelope = parseAiEnvelope(response.text);
  const action = envelope.actions.find(a => a.type === c.expected);
  const correctTarget = c.expected === "edit_photo" ? action?.source === c.source
    : c.self ? action?.request?.subjects?.some(ref => ref.kind === "self")
    : action?.request?.subjects?.some(ref => ref.kind === "person" && ref.name.toLowerCase().includes(c.target));
  const passed = Boolean(action && correctTarget && (c.expected !== "edit_photo" || !envelope.actions.some(a => a.type === "find_media")));
  const result = { id: c.id, passed, durationMs: response.durationMs, actions: envelope.actions };
  results.push(result);
  console.log(JSON.stringify(result));
}
const report = { checkedAt: new Date().toISOString(), model: env.OPENAI_CHAT_MODEL, passed: results.every(r => r.passed), externalPosts: 0, results,
  limitation: "Five synthetic planning probes; not a guarantee for every utterance or a live Telegram end-to-end test." };
await fs.writeFile(new URL("semantic-probe.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
if (!report.passed) process.exitCode = 1;
