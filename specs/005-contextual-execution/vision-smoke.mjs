// Manual live probe: one synthetic-image inference, no Telegram or action execution.
import fs from "node:fs/promises";
import crypto from "node:crypto";
import dotenv from "dotenv";
import sharp from "sharp";
import { OpenAiCompatibleChatProvider } from "../../dist/ai/openai-chat-provider.js";
import { parseAiEnvelope } from "../../dist/ai/action-schema.js";

const env = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
if (env.AI_CLI_PROVIDER !== "openai-compatible") throw new Error("This probe targets the configured OpenAI-compatible primary only.");
const width = 640, height = 400;
const x = crypto.randomInt(120, 520), y = crypto.randomInt(90, 310);
const svg = `<svg width="${width}" height="${height}"><rect width="100%" height="100%" fill="white"/><circle cx="${x}" cy="${y}" r="30" fill="red"/><rect x="20" y="20" width="55" height="40" fill="blue"/></svg>`;
const data = await sharp(Buffer.from(svg)).jpeg().toBuffer();
const source = "uploads/synthetic-vision-probe.jpg";
const prompt = `Locate the red circle in this supplied image and call annotate_image with source ${source}, shape circle, its center and dimensions as percentages, label target. Do not guess from the filename. No tools will actually execute in this smoke probe.`;
const provider = new OpenAiCompatibleChatProvider({ baseUrl: env.OPENAI_BASE_URL, apiKey: env.OPENAI_API_KEY, model: env.OPENAI_CHAT_MODEL, timeoutMs: 45000 });
const result = await provider.generate(prompt, { phase: "initial", allowedActions: ["annotate_image"], messages: [{ role: "user", content: prompt }], images: [{ artifactId: "synthetic", relativePath: source, mimeType: "image/jpeg", base64: data.toString("base64"), width, height }] });
const action = parseAiEnvelope(result.text).actions.find((item) => item.type === "annotate_image");
const annotation = action?.annotations[0];
const expected = { xPct: x / width * 100, yPct: y / height * 100 };
const passed = Boolean(annotation && annotation.shape === "circle" && action.source === source && Math.abs(annotation.xPct - expected.xPct) <= 5 && Math.abs(annotation.yPct - expected.yPct) <= 5);
const report = { checkedAt: new Date().toISOString(), provider: "openai-compatible", model: env.OPENAI_CHAT_MODEL, passed, durationMs: result.durationMs, imageBytes: data.length, expected, actual: annotation ?? null, externalPosts: 0, limitation: "One synthetic visual-grounding probe; not a live Telegram end-to-end evaluation." };
await fs.writeFile(new URL("vision-smoke.json", import.meta.url), JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify(report));
if (!passed) process.exitCode = 1;
