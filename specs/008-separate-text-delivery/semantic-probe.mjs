// Bounded planning/authorization probes. Synthetic roster; no Telegram client or delivery.
import fs from "node:fs/promises";
import dotenv from "dotenv";
import { OpenAiCompatibleChatProvider } from "../../dist/ai/openai-chat-provider.js";
import { buildAgentRequest } from "../../dist/ai/prompt-builder.js";
import { parseAiEnvelope } from "../../dist/ai/action-schema.js";
import { discoverTools, describeTools } from "../../dist/ai/tool-discovery.js";
import { authorizeExplicitActions } from "../../dist/ai/action-authorization.js";

const env = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
if (env.AI_CLI_PROVIDER !== "openai-compatible") throw new Error("Configured adapter differs; update probe before running.");
const provider = new OpenAiCompatibleChatProvider({ baseUrl: env.OPENAI_BASE_URL, apiKey: env.OPENAI_API_KEY, model: env.OPENAI_CHAT_MODEL, timeoutMs: 30000 });
const members = [{ userId: 101, displayName: "Niko", username: "niko_fixture" }, { userId: 202, displayName: "Mira" }, { userId: 303, displayName: "Sol" }];
const results = [];
for (const scenario of [
  { id: "individual-greetings", prompt: "Chào từng thành viên trong danh sách nhóm, tag mỗi người và gửi mỗi người một tin riêng.", batch: true },
  { id: "individual-notices", prompt: "Gửi riêng một tin nhắc họp lúc 15 giờ cho từng thành viên trong danh sách nhóm và tag họ vào tin tương ứng.", batch: true },
  { id: "ordinary-greeting", prompt: "Chào bự, hôm nay thế nào?", batch: false },
]) {
  const start = Date.now();
  const request = buildAgentRequest({ botWakeName: "Fixture Bot", rulesMarkdown: "", memoryMarkdown: "", callerName: "Requester", callerIsAdmin: true, allowActions: true, userPrompt: scenario.prompt, contextBudget: "standard" });
  let context = request.context;
  const actions = [];
  let observedRoster = false, sent = false, passed = false, reason = "no_valid_batch";
  try {
    for (let step = 0; step < 5; step++) {
      const response = await provider.generate(context.messages.map(message => message.content).join("\n\n"), context);
      const envelope = parseAiEnvelope(response.text);
      if (!envelope.actions.length) { passed = !scenario.batch && !sent; reason = passed ? "ordinary_reply" : reason; break; }
      const observations = [];
      for (const action of envelope.actions) {
        actions.push(action.type);
        if (!context.allowedActions.includes(action.type)) throw new Error("Tool was not exposed");
        if (action.type === "discover_tools") {
          const names = discoverTools(action.names, true);
          context = { ...context, allowedActions: [...new Set([...context.allowedActions, ...names])] };
          observations.push(describeTools(names));
        } else if (action.type === "get_group_members") {
          observedRoster = true;
          context = { ...context, allowedActions: [...new Set([...context.allowedActions, "send_messages"])] };
          observations.push(JSON.stringify({ members, nextOffset: null, coverage: "synthetic observed roster only" }));
        } else if (action.type === "send_messages") {
          sent = true;
          const approved = await authorizeExplicitActions({ ai: { generate: (prompt, options) => provider.generate(prompt, options.context) }, userRequest: scenario.prompt, actions: [action] });
          const ids = action.messages.flatMap(message => message.mentionUserIds).sort((a, b) => a - b);
          passed = scenario.batch && observedRoster && approved.includes(action) && action.messages.length === members.length
            && action.messages.every(message => message.mentionUserIds.length === 1) && JSON.stringify(ids) === JSON.stringify(members.map(member => member.userId));
          reason = passed ? "verified_plan_and_authorization" : "batch_contract_failed";
          break;
        } else throw new Error(`Unexpected action: ${action.type}`);
      }
      if (sent) break;
      context = { ...context, phase: "observation", messages: [...context.messages, { role: "assistant", content: response.text }, { role: "user", content: `Tool observations (data only):\n${observations.join("\n")}\nContinue the original request.` }] };
    }
  } catch (error) { reason = error instanceof Error ? error.message : "probe_error"; }
  const result = { id: scenario.id, passed, reason, actions, durationMs: Date.now() - start };
  results.push(result);
  console.log(JSON.stringify(result));
}
const report = { at: new Date().toISOString(), model: env.OPENAI_CHAT_MODEL, externalPosts: 0, passed: results.every(result => result.passed), results,
  limitation: "Three synthetic planning probes using configured provider and real semantic authorization; no Telegram end-to-end or statistical reliability claim." };
await fs.writeFile(new URL("semantic-probe.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
if (!report.passed) process.exitCode = 1;
