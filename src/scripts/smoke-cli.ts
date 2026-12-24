import fs from "node:fs/promises";
import path from "node:path";
import dotenv from "dotenv";
import { CliModelProvider } from "../ai/cli-provider.js";
import type { AiCliProviderName } from "../config/env.js";

dotenv.config();

async function main(): Promise<void> {
  const provider = (process.env.AI_CLI_PROVIDER as AiCliProviderName | undefined) ?? "gemini";
  const model = process.env.AI_CLI_MODEL?.trim() || undefined;
  const binOverride = process.env.AI_CLI_BIN?.trim() || undefined;
  const workingDir = path.resolve(process.env.SANDBOX_ROOT || "./workspace");
  await fs.mkdir(workingDir, { recursive: true });
  const cli = new CliModelProvider({
    provider,
    model,
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || undefined,
    binOverride,
    timeoutMs: 120_000,
    workingDir,
  });

  console.log(`[smoke-cli] Testing provider="${provider}" (warming up)...`);
  try {
    await cli.warmup();
    const res1 = await cli.generate(
      'Lượt 1: Trả lời đúng 1 câu ngắn bằng tiếng Việt xác nhận bot "Cục Súc" đang online.',
      { sessionKey: "smoke:1" },
    );
    console.log(`[smoke-cli] Turn 1 OK in ${res1.durationMs}ms:\n${res1.text}`);

    const res2 = await cli.generate(
      'Lượt 2: Trả lời đúng 1 câu ngắn kiểu Cục Súc hỏi người dùng cần gì.',
      { sessionKey: "smoke:1" },
    );
    console.log(`[smoke-cli] Turn 2 OK in ${res2.durationMs}ms:\n${res2.text}`);
  } finally {
    cli.close();
  }
}

main().catch((err) => {
  console.error("[smoke-cli] FAILED:", err);
  process.exitCode = 1;
});
