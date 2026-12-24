import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveTierRoute } from "../src/ai/cli-provider.js";
import {
  estimatePromptTokens,
  planContextBudget,
  shouldRunAutoRag,
} from "../src/ai/context-budgeter.js";
import { LocalVoiceTranscriber } from "../src/ai/local-transcriber.js";
import { buildAgentPrompt } from "../src/ai/prompt-builder.js";
import { selectToolGroups } from "../src/ai/tool-router.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { extractWakePrompt } from "../src/telegram/commands.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";
import {
  isAddressedToOtherMember,
  matchVoiceWakePrompt,
} from "../src/telegram/media-ingest.js";

const tempFiles: string[] = [];

afterEach(async () => {
  for (const f of tempFiles.splice(0, tempFiles.length)) {
    await fs.rm(f, { force: true }).catch(() => undefined);
  }
});

describe("Smart Orchestration v5 — Wave 1 (Adaptive Context Budgeting & RAG Gate)", () => {
  it("selects lite budget & skips Auto-RAG for casual short turns, saving >50% prompt tokens", () => {
    const groups = selectToolGroups({ userPrompt: "em đi đâu rồi?", callerIsAdmin: false });
    const plan = planContextBudget({ userPrompt: "em đi đâu rồi?", toolGroups: groups });
    expect(plan.level).toBe("lite");
    expect(plan.runAutoRag).toBe(false);
    expect(plan.includeLongTermMemory).toBe(false);
    expect(plan.includeGroupMembers).toBe(false);
    expect(plan.recommendedTier).toBe("balanced");

    const bigLongTerm = "Lịch sử tóm tắt dài nhiều tuần của nhóm. ".repeat(110);
    const manyTurns = Array.from({ length: 12 }, (_, i) => ({
      speaker: `@u${i}`,
      text: `Tin nhắn dài số ${i} với rất nhiều chi tiết công việc cũ.`,
    }));

    const litePrompt = buildAgentPrompt({
      botWakeName: "Cục Súc",
      rulesMarkdown: "- Rule chuẩn",
      memoryMarkdown: "- Memory nhóm",
      groupLongTermMemory: bigLongTerm,
      callerName: "@huynh",
      callerIsAdmin: false,
      allowActions: true,
      userPrompt: "em đi đâu rồi?",
      contextBudget: "lite",
      recentTurns: manyTurns,
    });
    const fullPrompt = buildAgentPrompt({
      botWakeName: "Cục Súc",
      rulesMarkdown: "- Rule chuẩn",
      memoryMarkdown: "- Memory nhóm",
      groupLongTermMemory: bigLongTerm,
      callerName: "@huynh",
      callerIsAdmin: false,
      allowActions: true,
      userPrompt: "em đi đâu rồi?",
      contextBudget: "full",
      recentTurns: manyTurns,
    });

    expect(estimatePromptTokens(litePrompt)).toBeLessThan(estimatePromptTokens(fullPrompt) * 0.55);
    expect(litePrompt).not.toContain("BỘ NHỚ DÀI HẠN");
  });

  it("activates Auto-RAG for standard Q&A and full/reasoning tier for analytical or image queries", () => {
    const qaPrompt = "Cách cấu hình nginx staging timeout khi dùng streaming là gì?";
    const qaGroups = selectToolGroups({ userPrompt: qaPrompt, callerIsAdmin: false });
    const qaPlan = planContextBudget({ userPrompt: qaPrompt, toolGroups: qaGroups });
    expect(qaPlan.level).toBe("standard");
    expect(qaPlan.runAutoRag).toBe(true);
    expect(qaPlan.recommendedTier).toBe("balanced");

    const deepPrompt = "Phân tích kiến trúc và so sánh điểm mạnh yếu của anh Tuấn trong nhóm";
    const deepGroups = selectToolGroups({ userPrompt: deepPrompt, callerIsAdmin: true });
    const deepPlan = planContextBudget({
      userPrompt: deepPrompt,
      toolGroups: deepGroups,
      callerIsAdmin: true,
    });
    expect(deepPlan.level).toBe("full");
    expect(deepPlan.recommendedTier).toBe("reasoning");
    expect(deepPlan.includeGroupMembers).toBe(true);

    // Closed tasks skip Auto-RAG
    expect(shouldRunAutoRag("vẽ ảnh con mèo uống cà phê", ["expressions", "image_gen"], "standard")).toBe(false);
    expect(shouldRunAutoRag("bảng xếp hạng tương tác từ sáng tới giờ", ["expressions", "activity_ranking"], "standard")).toBe(false);

    // Telemetry displays budget & token stats cleanly
    const metrics = new MetricsStore();
    metrics.recordRagQuery({
      chatId: -1001,
      durationMs: 0,
      hitCount: 0,
      hadBm25: false,
      hadVector: false,
      rewritten: false,
      skipped: true,
      budgetLevel: "lite",
      estimatedPromptTokens: 420,
    });
    const rep = metrics.formatReport(-1001);
    expect(rep).toContain("Tiết kiệm (skip): 1");
    expect(rep).toContain("TB ~420 tok/lượt");
  });
});

describe("Smart Orchestration v5 — Wave 2 (Intent-Aware 2-Phase Voice & Long Audio)", () => {
  it("matches phonetic STT wake variants and blocks interrupting voice notes addressed to other members", () => {
    // Phonetic STT variant "Bụ ơi" / "Cục Xúc" matches bot wake
    expect(
      matchVoiceWakePrompt(
        "Bụ ơi trưa nay ăn gì thế?",
        ["Cục Súc", "Bé Bự", "Bự"],
        "cuc_suc_local_bot",
        false,
        extractWakePrompt,
      ),
    ).toBeTruthy();

    expect(
      matchVoiceWakePrompt(
        "Cục Xúc kiểm tra giúp anh lịch hôm nay",
        ["Cục Súc"],
        "cuc_suc_local_bot",
        false,
        extractWakePrompt,
      ),
    ).toBeTruthy();

    // Voice explicitly addressing another human member in the group -> MUST return true (bot stays SILENT)
    const roster = [
      { userId: 1, displayName: "Huynh", username: "huynhnv135", firstSeenAt: "", lastSeenAt: "" },
      { userId: 2, displayName: "E. Hưng EPAY", username: "hungnq1108", firstSeenAt: "", lastSeenAt: "" },
      { userId: 3, displayName: "A Tuấn Epay", username: "tuannmtt", firstSeenAt: "", lastSeenAt: "" },
    ];
    expect(isAddressedToOtherMember("Anh Hưng ơi chiều gửi em báo cáo nhé", roster, 1)).toBe(true);
    expect(isAddressedToOtherMember("Tuấn ơi trưa đi ăn bún chả không", roster, 1)).toBe(true);
    expect(isAddressedToOtherMember("Trời nay lạnh quá đi làm mệt ghê", roster, 1)).toBe(false);
  });

  it("passes chunk_length_s=30 and stride_length_s=5 to Whisper for long audio up to 600s", async () => {
    const fakeAudioPath = path.join(os.tmpdir(), `cucsuc-long-voice-${Date.now()}.ogg`);
    await fs.writeFile(fakeAudioPath, Buffer.from("fake-ogg-bytes"));
    tempFiles.push(fakeAudioPath);

    let capturedOpts: Record<string, unknown> | undefined;
    const fakePipeline = Object.assign(
      async (_audio: Float32Array, opts?: Record<string, unknown>) => {
        capturedOpts = opts;
        return { text: "Nội dung cuộc họp dài 5 phút đã được chép đầy đủ." };
      },
      { dispose: async () => undefined },
    );

    const transcriber = new LocalVoiceTranscriber({
      modelId: "mock-whisper-small",
      decodeFn: async () => new Float32Array([0.1, -0.1, 0.2, -0.2]),
      pipelineLoader: async () => fakePipeline,
    });

    // 300s (5 minutes) is now accepted cleanly (up to 600s)
    const res = await transcriber.transcribeFile(fakeAudioPath, 300);
    expect(res.text).toContain("5 phút");
    expect(capturedOpts?.chunk_length_s).toBe(30);
    expect(capturedOpts?.stride_length_s).toBe(5);

    // Over 600s is rejected safely
    await expect(transcriber.transcribeFile(fakeAudioPath, 650)).rejects.toThrow("vượt quá giới hạn");
    await transcriber.dispose();
  });

  it("includes voice-transcript restraint instructions when EngagementEngine Tier 2 evaluates a voice note", async () => {
    let seenPrompt = "";
    const engine = new EngagementEngine(
      {
        generate: async (prompt) => {
          seenPrompt = prompt;
          return { text: '{"score":2,"action":"SILENT"}' };
        },
      },
      { jitterMinMs: 0, jitterMaxMs: 0, minTier2CooldownMs: 0 },
    );

    engine.recordHumanMessage(-100999);
    const res = await engine.evaluateTier2({
      chatId: -100999,
      mode: "social",
      limitPer30MinOverride: "unlimited",
      botWakeName: "Cục Súc",
      speakerName: "@huynh",
      text: "Chiều nay mọi người nhớ nộp báo cáo đúng giờ nhé",
      recentTurns: [],
      isVoiceTranscript: true,
    });
    expect(res.action).toBe("SILENT");
    expect(seenPrompt).toContain("LƯU Ý TIN NHẮN THOẠI");
  });
});

describe("Smart Orchestration v5 — Wave 3 (Model-Agnostic Capability Tiers)", () => {
  it("routes fast / balanced / reasoning tiers independently of vendor names", () => {
    // Auto defaults when proxy is available: fast -> proxy, balanced/reasoning -> primary
    expect(resolveTierRoute({ tier: "fast", hasProxy: true })).toBe("proxy");
    expect(resolveTierRoute({ tier: "balanced", hasProxy: true })).toBe("primary");
    expect(resolveTierRoute({ tier: "reasoning", hasProxy: true })).toBe("primary");

    // Explicit env tier routing overrides
    expect(
      resolveTierRoute({
        tier: "balanced",
        tierRouting: { balanced: "proxy", reasoning: "primary" },
        hasProxy: true,
      }),
    ).toBe("proxy");
    expect(
      resolveTierRoute({
        tier: "fast",
        tierRouting: { fast: "primary" },
        hasProxy: true,
      }),
    ).toBe("primary");

    // Always falls back cleanly to primary when proxy is absent
    expect(
      resolveTierRoute({
        tier: "fast",
        tierRouting: { fast: "proxy" },
        hasProxy: false,
      }),
    ).toBe("primary");
  });
});
