// A small, synthetic, read-only vision check. No Telegram client or real group data.
import sharp from "sharp";
import fs from "node:fs/promises";
import dotenv from "dotenv";
import { OpenAiCompatibleChatProvider } from "../../dist/ai/openai-chat-provider.js";
import { reviewGeneratedImage } from "../../dist/ai/image-review.js";

const env = dotenv.parse(await fs.readFile(new URL("../../.env.docker", import.meta.url)));
if (env.AI_CLI_PROVIDER !== "openai-compatible" || !env.OPENAI_API_KEY || !env.OPENAI_BASE_URL) {
  throw new Error("This check needs the configured OpenAI-compatible primary.");
}
const provider = new OpenAiCompatibleChatProvider({ baseUrl: env.OPENAI_BASE_URL, apiKey: env.OPENAI_API_KEY,
  model: env.OPENAI_CHAT_MODEL, timeoutMs: 20_000 });
const ai = { generate: (prompt, options) => provider.generate(prompt, options.context) };
const svg = '<svg width="800" height="500"><rect width="800" height="500" fill="white"/>' +
  '<circle cx="400" cy="140" r="105" fill="red"/><text x="400" y="400" font-size="96" font-family="Arial" ' +
  'font-weight="bold" fill="black" text-anchor="middle">12:34:56</text></svg>';
const pixels = await sharp(Buffer.from(svg)).png().toBuffer();
const current = "Vẽ lại giúp mình.";
const samples = [
  ["match", "Vẽ một hình tròn màu đỏ trên nền trắng, bên dưới có dòng chữ đen 12:34:56.", "allow"],
  ["scene", "Vẽ một chiếc xe buýt đang đi giữa trời mưa, bảng giờ ghi 12:34:56.", "mismatch"],
  ["digits", "Vẽ một hình tròn màu đỏ trên nền trắng, bên dưới có dòng chữ đen 12:34:58.", "mismatch"],
];
for (const [label, reply, expected] of samples) {
  const start = Date.now();
  let decision = "allow";
  try {
    await reviewGeneratedImage(ai, pixels, { current, reply });
  } catch (error) {
    decision = error.message.includes("lệch yêu cầu") ? "mismatch" : "unverified";
  }
  console.log(JSON.stringify({ label, expected, decision, durationMs: Date.now() - start }));
  if (decision !== expected) process.exitCode = 1;
}
