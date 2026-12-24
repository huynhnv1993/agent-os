import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { aiActionSchema } from "../src/ai/action-schema.js";
import { resolveTierRoute } from "../src/ai/cli-provider.js";
import { DEFAULT_LOCAL_WHISPER_MODEL } from "../src/ai/local-transcriber.js";
import { buildAgentPrompt } from "../src/ai/prompt-builder.js";
import { selectToolGroups } from "../src/ai/tool-router.js";
import { repairVoiceTranscript, type VoiceRepairAiClient } from "../src/ai/voice-repair.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";

const tempDirs: string[] = [];

async function makeStore(): Promise<{ sandbox: SandboxFs; store: KnowledgeStore }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-voice-upg-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir);
  await sandbox.ensureRoot();
  const store = new KnowledgeStore(sandbox);
  await store.init();
  return { sandbox, store };
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("Voice & Engagement Upgrade", () => {
  it("uses VinAI PhoWhisper-small ONNX as the default Vietnamese local STT model", () => {
    expect(DEFAULT_LOCAL_WHISPER_MODEL).toBe("huuquyet/PhoWhisper-small");
  });

  it("repairs Vietnamese homophone/proper-noun STT errors using group aliases, roster & recent turns on fast tier", async () => {
    let capturedPrompt = "";
    let capturedTier: string | undefined;
    const mockAi: VoiceRepairAiClient = {
      async generate(prompt, opts) {
        capturedPrompt = prompt;
        capturedTier = opts?.tier;
        return { text: '"Bự ơi gọi em Nhật dậy"' };
      },
    };

    const res = await repairVoiceTranscript(mockAi, {
      rawTranscript: "Bựt ngay gọi em nhạc dạy",
      botWakeName: "Cục Súc",
      botAliases: ["bự", "bé bự"],
      memberNames: ["Long Nhat Nguyen (@nhatnl)", "Chủ tịt (@vuta19)"],
      recentTurns: [{ speaker: "@huynhnv135", text: "không thấy Nhật nói gì" }],
    });

    expect(capturedTier).toBe("fast");
    expect(capturedPrompt).toContain("bự");
    expect(capturedPrompt).toContain("@nhatnl");
    expect(res.repaired).toBe(true);
    expect(res.text).toBe("Bự ơi gọi em Nhật dậy");
  });

  it("fails open cleanly to raw transcript when voice repair times out or hallucinates a verbose reply", async () => {
    const hallucinatingAi: VoiceRepairAiClient = {
      async generate() {
        return {
          text: "Dạ vâng anh ơi em đã hiểu ý anh rồi để em đi gọi ngay cho anh nha chúc anh một ngày vui vẻ tốt lành!",
        };
      },
    };
    const r1 = await repairVoiceTranscript(hallucinatingAi, {
      rawTranscript: "Gọi chủ tịt",
      botWakeName: "Cục Súc",
    });
    expect(r1.repaired).toBe(false);
    expect(r1.text).toBe("Gọi chủ tịt");

    const slowAi: VoiceRepairAiClient = {
      async generate() {
        await new Promise((r) => setTimeout(r, 200));
        return { text: "Quá trễ" };
      },
    };
    const r2 = await repairVoiceTranscript(slowAi, {
      rawTranscript: "Bự ơi",
      botWakeName: "Cục Súc",
      timeoutMs: 30,
    });
    expect(r2.repaired).toBe(false);
    expect(r2.text).toBe("Bự ơi");
  });

  it("persists per-group voiceEchoMode (defaulting to 'off') across reloads and other profile writes", async () => {
    const { sandbox, store } = await makeStore();
    const chatId = -100555666;

    expect(await store.getGroupVoiceEchoMode(chatId)).toBe("off");

    await store.setGroupVoiceEchoMode(chatId, "long_only", "@huynhnv135");
    expect(await store.getGroupVoiceEchoMode(chatId)).toBe("long_only");

    // Mutating chat mode or limit must NOT wipe voiceEchoMode
    await store.setGroupChatMode(chatId, "social", "@huynhnv135");
    await store.setGroupChatModeLimit(chatId, "unlimited", "@huynhnv135");

    const fresh = new KnowledgeStore(sandbox);
    expect(await fresh.getGroupVoiceEchoMode(chatId)).toBe("long_only");
    expect(await fresh.getGroupChatMode(chatId)).toBe("social");
    expect(await fresh.getGroupChatModeLimit(chatId)).toBe("unlimited");

    await fresh.setGroupVoiceEchoMode(chatId, "on", "@huynhnv135");
    expect(await new KnowledgeStore(sandbox).getGroupVoiceEchoMode(chatId)).toBe("on");
  });

  it("injects groupStatusSummary into buildAgentPrompt across all budgets and supports voiceEcho in set_chat_mode", () => {
    const litePrompt = buildAgentPrompt({
      botWakeName: "Cục Súc",
      rulesMarkdown: "- Rule chuẩn",
      memoryMarkdown: "- Memory",
      groupStatusSummary: "Chế độ tương tác = social | Trần tự bắt chuyện 30p = không giới hạn (unlimited) | In text sau voice (voiceEcho) = off",
      callerName: "@huynhnv135",
      callerIsAdmin: true,
      allowActions: true,
      userPrompt: "em đang ở chế độ nào?",
      contextBudget: "lite",
    });

    expect(litePrompt).toContain("Chế độ tương tác = social");
    expect(litePrompt).toContain("voiceEcho) = off");

    const parsed = aiActionSchema.parse({ type: "set_chat_mode", voiceEcho: "off" });
    expect(parsed.type).toBe("set_chat_mode");

    const groups = selectToolGroups({
      userPrompt: "thôi không cần viết text voice ra nữa em nhé",
      callerIsAdmin: true,
    });
    expect(groups).toContain("core_memory");
  });

  it("routes all tiers to primary when OpenAI proxy is disabled and guides Tier-2 accurately when voiceEchoed is false", async () => {
    expect(resolveTierRoute({ tier: "fast", hasProxy: false })).toBe("primary");
    expect(resolveTierRoute({ tier: "balanced", hasProxy: false })).toBe("primary");
    expect(resolveTierRoute({ tier: "reasoning", hasProxy: false })).toBe("primary");

    let seenPrompt = "";
    const engine = new EngagementEngine(
      {
        async generate(prompt) {
          seenPrompt = prompt;
          return { text: '{"score":9,"action":"CHIME_IN","reply":"Dạ em gọi ngay đây anh ơi!"}' };
        },
      },
      { jitterMinMs: 0, jitterMaxMs: 0, minTier2CooldownMs: 0 },
    );
    engine.recordHumanMessage(-100888);
    const res = await engine.evaluateTier2({
      chatId: -100888,
      mode: "social",
      limitPer30MinOverride: "unlimited",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      text: "gọi em Nhật dậy cho anh.",
      recentTurns: [],
      isVoiceTranscript: true,
      voiceEchoed: false,
    });

    expect(seenPrompt).toContain("bot CHƯA in text ra nhóm");
    expect(res.action).toBe("CHIME_IN");
  });
});
