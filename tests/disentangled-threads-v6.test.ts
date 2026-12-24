import { describe, expect, it } from "vitest";
import type { TextEmbedder } from "../src/ai/local-embedder.js";
import { buildAgentPrompt } from "../src/ai/prompt-builder.js";
import { GroupThreadTracker } from "../src/ai/thread-tracker.js";
import { selectToolGroups } from "../src/ai/tool-router.js";
import {
  EngagementEngine,
  isToolTaskRequest,
} from "../src/telegram/engagement-engine.js";
import { BoundedSerialQueue } from "../src/telegram/media-ingest.js";

/**
 * Deterministic mock 384d-like topic embedder mapping keywords into orthogonal basis vectors
 * so semantic thread clustering tests run in <1ms with zero network/model load.
 */
function makeMockEmbedder(): TextEmbedder {
  const vecFor = (text: string): Float32Array => {
    const t = text.toLowerCase();
    const v = new Float32Array(4);
    if (t.includes("xổ số") || t.includes("chốt kèo") || t.includes("87") || t.includes("anh sáng")) {
      v[0] = 1;
    } else if (t.includes("nâng cấp") || t.includes("version") || t.includes("cà khịa") || t.includes("đơ")) {
      v[1] = 1;
    } else if (t.includes("tương tác") || t.includes("thống kê") || t.includes("xếp hạng") || t.includes("nhắc nhẹ")) {
      v[2] = 1;
    } else {
      v[3] = 1;
    }
    return v;
  };
  return {
    modelId: "mock-topic-embedder",
    dimensions: 4,
    isReady: true,
    embed: async (text: string) => vecFor(text),
    dispose: async () => undefined,
  };
}

describe("v6 Package 1 — Per-User Follow-up Floor & Tier-2 Smart HANDOFF", () => {
  it("preserves User A's open follow-up floor even after User B chats with the bot in between", async () => {
    let seenPromptForA = "";
    const engine = new EngagementEngine(
      {
        async generate(prompt) {
          seenPromptForA = prompt;
          return { text: JSON.stringify({ intent: "followup", confidence: 0.91 }) };
        },
      },
      { jitterMinMs: 0, jitterMaxMs: 0, minTier2CooldownMs: 0 },
    );

    const t0 = 1_700_000_000_000;
    // Bot replies to User A (Huynh)
    engine.recordBotReply(-100590, "Anh Sáng chốt kèo 87-1 rồi nhé anh Huỳnh!", 6155, false, t0);
    // 10s later, User B (Tuấn) jumps in and bot replies to User B
    engine.recordBotReply(-100590, "Nâng cấp nhẹ cho đỡ đơ thôi anh Tuấn ơi!", 5405, false, t0 + 10_000);

    // 25s after t0, User A replies without naming the bot -> MUST match User A's personal floor (NOT User B's!)
    const decision = await engine.evaluateFollowUp({
      chatId: -100590,
      mode: "social",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      speakerUserId: 6155,
      text: "làm bài thơ tặng anh ấy đi",
      isReplyToOtherUser: false,
      mentionsOtherUsername: false,
      recentTurns: [],
      nowMs: t0 + 25_000,
    });

    expect(decision.shouldFollowUp).toBe(true);
    expect(decision.reason).toBe("user_floor_followup_matched");
    expect(seenPromptForA).toContain("Anh Sáng chốt kèo 87-1");
    expect(seenPromptForA).not.toContain("đỡ đơ thôi anh Tuấn");
  });

  it("matches 'ai tương tác ít nhắc nhẹ cái đi' at 0ms for HANDOFF & activity_ranking, and lets Tier-2 AI emit HANDOFF safely", async () => {
    expect(isToolTaskRequest("ai tương tác ít nhắc nhẹ cái đi")).toBe(true);
    expect(selectToolGroups({ userPrompt: "ai tương tác ít nhắc nhẹ cái đi", callerIsAdmin: false })).toContain(
      "activity_ranking",
    );

    const t0 = 1_700_000_000_000;
    const engine = new EngagementEngine(
      {
        async generate() {
          return { text: JSON.stringify({ score: 9, action: "HANDOFF" }) };
        },
      },
      { jitterMinMs: 0, jitterMaxMs: 0, minTier2CooldownMs: 0 },
    );

    // 1. 0ms fast-path HANDOFF when bot recently spoke
    engine.recordBotReply(-1001, "Chào cả nhà", 6155, false, t0);
    engine.recordHumanMessage(-1001);
    const fastHandoff = await engine.evaluateTier2({
      chatId: -1001,
      mode: "social",
      limitPer30MinOverride: "unlimited",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      text: "ai tương tác ít nhắc nhẹ cái đi",
      recentTurns: [],
      nowMs: t0 + 40_000,
    });
    expect(fastHandoff.action).toBe("HANDOFF");
    expect(fastHandoff.reason).toBe("tool_task_handoff");

    // 2. Arbitrary tool request not in regex -> Tier-2 AI emits HANDOFF in social mode
    engine.recordHumanMessage(-1001);
    const aiHandoff = await engine.evaluateTier2({
      chatId: -1001,
      mode: "social",
      limitPer30MinOverride: "unlimited",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      text: "kiểm tra giúp xem hôm nay nhóm còn việc gì tồn không em",
      recentTurns: [],
      nowMs: t0 + 90_000,
    });
    expect(aiHandoff.action).toBe("HANDOFF");
    expect(aiHandoff.reason).toBe("scorer_tool_handoff");

    // 3. Lurker mode must NEVER allow HANDOFF (downgrades to REACT_ONLY)
    engine.recordHumanMessage(-1002);
    engine.recordHumanMessage(-1002);
    const lurkerRes = await engine.evaluateTier2({
      chatId: -1002,
      mode: "lurker",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      text: "kiểm tra giúp xem hôm nay nhóm còn việc gì tồn không em",
      recentTurns: [],
      nowMs: t0 + 90_000,
    });
    expect(lurkerRes.action).toBe("REACT_ONLY");
  });
});

describe("v6 Package 2 — GroupThreadTracker Disentangled Working Memory", () => {
  it("separates 3 interleaved topics via vectors & reply-to graph and formats focused + parallel prompt views", async () => {
    const tracker = new GroupThreadTracker(makeMockEmbedder(), {
      maxActiveThreads: 5,
      similarityThreshold: 0.56,
    });
    const chatId = -1005900104310;
    const t0 = 1_700_000_000_000;

    // Topic A: Xổ số anh Sáng
    const thA = await tracker.ingestMessage({
      chatId,
      messageId: 101,
      userId: 10,
      speaker: "@sang",
      text: "Hôm nay anh Sáng chốt kèo xổ số 87 ăn 1 nhé anh em",
      nowMs: t0,
    });
    tracker.recordBotTurn(chatId, "Cục Súc", "Ghi nhận kèo 87-1 của anh Sáng!", {
      threadId: thA,
      messageId: 102,
      nowMs: t0 + 5_000,
    });

    // Topic B: Nâng cấp bot
    const thB = await tracker.ingestMessage({
      chatId,
      messageId: 103,
      userId: 20,
      speaker: "@tuannmtt",
      text: "Nâng cấp version mới cho bot đỡ đơ à mọi người",
      nowMs: t0 + 20_000,
    });
    expect(thB).not.toBe(thA);

    // Topic C: Thống kê tương tác
    const thC = await tracker.ingestMessage({
      chatId,
      messageId: 104,
      userId: 30,
      speaker: "@huynhnv135",
      text: "Kiểm tra xếp hạng xem hôm nay ai tương tác ít nhất để nhắc nhẹ",
      nowMs: t0 + 40_000,
    });
    expect(thC).not.toBe(thA);
    expect(thC).not.toBe(thB);

    // Later, someone replies directly to bot's msgId=102 (Topic A) with a short ambiguous message!
    const thReplyA = await tracker.ingestMessage({
      chatId,
      messageId: 105,
      replyToMessageId: 102,
      userId: 40,
      speaker: "@acongpham",
      text: "chốt rồi à?",
      nowMs: t0 + 60_000,
    });
    expect(thReplyA).toBe(thA);

    // Build standard context view for the reply to Topic A
    const viewStd = tracker.buildContextView(chatId, {
      activeThreadId: thReplyA,
      budget: "standard",
      nowMs: t0 + 61_000,
    });
    expect(viewStd.activeThreadCount).toBe(3);
    expect(viewStd.activeThreadTurns.map((t) => t.speaker)).toEqual(["@sang", "Cục Súc", "@acongpham"]);
    expect(viewStd.parallelThreadsSummary).toContain("@tuannmtt");
    expect(viewStd.parallelThreadsSummary).toContain("@huynhnv135");

    // Prompt builder renders both active thread & parallel peripheral context in standard mode,
    // and omits parallel threads in lite mode
    const stdPrompt = buildAgentPrompt({
      botWakeName: "Cục Súc",
      rulesMarkdown: "- Rule",
      memoryMarkdown: "- Mem",
      callerName: "@acongpham",
      callerIsAdmin: false,
      allowActions: true,
      userPrompt: "chốt rồi à?",
      contextBudget: "standard",
      recentTurns: viewStd.activeThreadTurns,
      parallelThreadsSummary: viewStd.parallelThreadsSummary,
    });
    expect(stdPrompt).toContain("MẠCH HỘI THOẠI HIỆN TẠI");
    expect(stdPrompt).toContain("BỐI CẢNH CÁC MẠCH SONG SONG");

    const litePrompt = buildAgentPrompt({
      botWakeName: "Cục Súc",
      rulesMarkdown: "- Rule",
      memoryMarkdown: "- Mem",
      callerName: "@acongpham",
      callerIsAdmin: false,
      allowActions: true,
      userPrompt: "ok",
      contextBudget: "lite",
      recentTurns: viewStd.activeThreadTurns,
      parallelThreadsSummary: viewStd.parallelThreadsSummary,
    });
    expect(litePrompt).not.toContain("BỐI CẢNH CÁC MẠCH SONG SONG");
  });
});

describe("v6 Package 3 — Detached Media Lane concurrency isolation", () => {
  it("runs slow media generation off the main chat queue so chat replies finish without waiting", async () => {
    const mediaQueue = new BoundedSerialQueue(4);
    const completionOrder: string[] = [];

    // Start slow 120ms media job on detached media lane
    const accepted = mediaQueue.enqueue(async () => {
      await new Promise((r) => setTimeout(r, 120));
      completionOrder.push("media_draw_done");
    });
    expect(accepted).toBe(true);

    // Simultaneously run a fast 10ms chat task on main chat lane
    await new Promise<void>((resolve) => {
      setTimeout(() => {
        completionOrder.push("chat_reply_done");
        resolve();
      }, 10);
    });

    // Wait for slow media task to finish
    await new Promise((r) => setTimeout(r, 150));

    expect(completionOrder).toEqual(["chat_reply_done", "media_draw_done"]);
  });
});
