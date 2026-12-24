import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import {
  EngagementEngine,
  isEmpathyOrEmotionCue,
  type EngagementAiClient,
} from "../src/telegram/engagement-engine.js";

const tempDirs: string[] = [];

async function makeStore(): Promise<{ sandbox: SandboxFs; store: KnowledgeStore }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-engage-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir);
  await sandbox.ensureRoot();
  const store = new KnowledgeStore(sandbox);
  await store.init();
  return { sandbox, store };
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

describe("KnowledgeStore GroupChatMode persistence & compatibility", () => {
  it("defaults to 'followup', persists all 5 modes, and keeps /ambient toggles backward-compatible", async () => {
    const { sandbox, store } = await makeStore();
    expect(await store.getGroupChatMode(-100900)).toBe("followup");
    expect(await store.isGroupAmbientEnabled(-100900)).toBe(false);

    await store.setGroupChatMode(-100900, "party", "@huynhnv135");
    expect(await store.getGroupChatMode(-100900)).toBe("party");
    expect(await store.isGroupAmbientEnabled(-100900)).toBe(true);

    // Verify reload from disk preserves exact mode
    const freshStore = new KnowledgeStore(sandbox);
    expect(await freshStore.getGroupChatMode(-100900)).toBe("party");

    // Legacy /ambient off -> strict, /ambient on -> social
    await freshStore.setGroupAmbientEnabled(-100900, false, "@huynhnv135");
    expect(await freshStore.getGroupChatMode(-100900)).toBe("strict");
    await freshStore.setGroupAmbientEnabled(-100900, true, "@huynhnv135");
    expect(await freshStore.getGroupChatMode(-100900)).toBe("social");

    // Custom / unlimited 30-min budget persists cleanly across reloads and mode changes
    await freshStore.setGroupChatModeLimit(-100900, "unlimited", "@huynhnv135");
    expect(await freshStore.getGroupChatModeLimit(-100900)).toBe("unlimited");
    await freshStore.setGroupChatMode(-100900, "party", "@huynhnv135");
    expect(await freshStore.getGroupChatModeLimit(-100900)).toBe("unlimited");
    const reloadedAgain = new KnowledgeStore(sandbox);
    expect(await reloadedAgain.getGroupChatModeLimit(-100900)).toBe("unlimited");
    await reloadedAgain.setGroupChatModeLimit(-100900, 12, "@huynhnv135");
    expect(await reloadedAgain.getGroupChatModeLimit(-100900)).toBe(12);
    await reloadedAgain.setGroupChatModeLimit(-100900, null, "@huynhnv135");
    expect(await reloadedAgain.getGroupChatModeLimit(-100900)).toBeUndefined();
  });
});

describe("EngagementEngine — Tier 1 (Follow-up Floor) & Tier 2 (Lurker/Social/Party)", () => {
  it("detects natural follow-ups within 90s on fast proxy lane without touching main session, and enforces boundaries", async () => {
    const capturedOptions: Array<{ sessionKey?: string; preferProvider?: string; tier?: string } | undefined> = [];
    const mockAi: EngagementAiClient = {
      async generate(_prompt, opts) {
        capturedOptions.push(opts);
        return { text: JSON.stringify({ intent: "followup", confidence: 0.88 }) };
      },
    };

    const engine = new EngagementEngine(mockAi, {
      preferFastProxy: true,
      jitterMinMs: 0,
      jitterMaxMs: 0,
    });

    const t0 = 1_700_000_000_000;
    engine.recordBotReply(-1001, "Anh Công thích prompt tiếng Anh với test luật nối từ lắm!", 6155, false, t0);

    // 1) 15s later, same user responds naturally without naming bot -> matches followup on fast proxy lane (no sessionKey!)
    const hit = await engine.evaluateFollowUp({
      chatId: -1001,
      mode: "followup",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      speakerUserId: 6155,
      text: "chuẩn đấy, thế còn anh Tuấn thì sao?",
      isReplyToOtherUser: false,
      mentionsOtherUsername: false,
      recentTurns: [],
      nowMs: t0 + 15_000,
    });
    expect(hit.shouldFollowUp).toBe(true);
    expect(capturedOptions[0]?.tier).toBe("fast");
    expect(capturedOptions[0]?.preferProvider).toBeUndefined();
    expect(capturedOptions[0]?.sessionKey).toBeUndefined();

    // 2) Replying to another human or @mentioning someone else -> rejected at 0ms (no extra AI call)
    const callsBefore = capturedOptions.length;
    const replyOther = await engine.evaluateFollowUp({
      chatId: -1001,
      mode: "followup",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      speakerUserId: 6155,
      text: "ok anh nhé",
      isReplyToOtherUser: true,
      mentionsOtherUsername: false,
      recentTurns: [],
      nowMs: t0 + 20_000,
    });
    expect(replyOther.shouldFollowUp).toBe(false);
    expect(capturedOptions.length).toBe(callsBefore);

    // 3) Strict mode never evaluates follow-up
    const strictRes = await engine.evaluateFollowUp({
      chatId: -1001,
      mode: "strict",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      speakerUserId: 6155,
      text: "thế chiều ăn gì?",
      isReplyToOtherUser: false,
      mentionsOtherUsername: false,
      recentTurns: [],
      nowMs: t0 + 25_000,
    });
    expect(strictRes.shouldFollowUp).toBe(false);
    expect(capturedOptions.length).toBe(callsBefore);

    // 4) Expired after 90s -> closes floor without AI call
    const expired = await engine.evaluateFollowUp({
      chatId: -1001,
      mode: "followup",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      speakerUserId: 6155,
      text: "vẫn câu đó",
      isReplyToOtherUser: false,
      mentionsOtherUsername: false,
      recentTurns: [],
      nowMs: t0 + 95_000,
    });
    expect(expired.shouldFollowUp).toBe(false);
    expect(expired.reason).toBe("floor_expired");
    expect(capturedOptions.length).toBe(callsBefore);
  });

  it("yields cleanly during anti-collision jitter when another bot (Nở / Linh Nhi) speaks", async () => {
    let aiCalls = 0;
    const mockAi: EngagementAiClient = {
      async generate() {
        aiCalls += 1;
        return { text: JSON.stringify({ score: 9, action: "CHIME_IN", reply: "Kèo ngon quá!" }) };
      },
    };

    const engine = new EngagementEngine(mockAi, {
      jitterMinMs: 60,
      jitterMaxMs: 60,
    });

    for (let i = 0; i < 6; i += 1) engine.recordHumanMessage(-1002);

    const evalPromise = engine.evaluateTier2({
      chatId: -1002,
      mode: "social",
      botWakeName: "Cục Súc",
      speakerName: "@member",
      text: "Chiều nay anh em có chốt kèo bia hơi không nhỉ?",
      recentTurns: [],
    });

    // External bot speaks 15ms into our 60ms jitter -> we must yield with 0 AI calls!
    await new Promise((r) => setTimeout(r, 15));
    engine.recordExternalBotActivity(-1002);

    const decision = await evalPromise;
    expect(decision.action).toBe("SILENT");
    expect(decision.reason).toBe("yielded_to_new_activity");
    expect(aiCalls).toBe(0);
  });

  it("enforces lurker react-only, social score>=8 & 30m budget, and party score>=7 with mediaMood", async () => {
    let nextScore = 9;
    const mockAi: EngagementAiClient = {
      async generate() {
        return {
          text: JSON.stringify({
            score: nextScore,
            action: "CHIME_IN",
            emoji: "🔥",
            reply: "Chốt luôn anh ơi, không bàn lùi!",
            mediaMood: "chay",
          }),
        };
      },
    };

    const engine = new EngagementEngine(mockAi, {
      jitterMinMs: 0,
      jitterMaxMs: 0,
      minTier2CooldownMs: 0,
    });

    const t = 1_700_000_000_000;

    // 1) Lurker downgrades CHIME_IN -> REACT_ONLY (after 2 human messages)
    for (let i = 0; i < 2; i += 1) engine.recordHumanMessage(-1003);
    const lurkerDec = await engine.evaluateTier2({
      chatId: -1003,
      mode: "lurker",
      botWakeName: "Cục Súc",
      speakerName: "@member",
      text: "Team vừa deploy xong production mượt như nhung luôn!",
      recentTurns: [],
      nowMs: t,
    });
    expect(lurkerDec.action).toBe("REACT_ONLY");
    expect(lurkerDec.emoji).toBe("🔥");

    // 2) Social requires >= 3 human msgs AND score >= 8 (score 7 downgrades to REACT_ONLY)
    for (let i = 0; i < 3; i += 1) engine.recordHumanMessage(-1004);
    nextScore = 7;
    const socialLow = await engine.evaluateTier2({
      chatId: -1004,
      mode: "social",
      botWakeName: "Cục Súc",
      speakerName: "@member",
      text: "Trưa nay đi ăn phở bò hay bún chả anh em ơi?",
      recentTurns: [],
      nowMs: t,
    });
    expect(socialLow.action).toBe("REACT_ONLY");

    // 3) Party allows CHIME_IN at score 7 (after 2 human msgs) AND preserves mediaMood
    for (let i = 0; i < 2; i += 1) engine.recordHumanMessage(-1005);
    nextScore = 7;
    const partyDec = await engine.evaluateTier2({
      chatId: -1005,
      mode: "party",
      botWakeName: "Cục Súc",
      speakerName: "@member",
      text: "Tối nay làm kèo lẩu nướng hoành tráng nào anh em!",
      recentTurns: [],
      nowMs: t,
    });
    expect(partyDec.action).toBe("CHIME_IN");
    expect(partyDec.mediaMood).toBe("chay");

    // 4) Empathy Fast-Pass allows short heartfelt mood messages ("mệt quá") & standalone emotional emojis ("🥲") after 1 msg
    expect(isEmpathyOrEmotionCue("mệt quá")).toBe(true);
    expect(isEmpathyOrEmotionCue("nay a hơi mệt")).toBe(true);
    expect(isEmpathyOrEmotionCue("🥲")).toBe(true);
    expect(isEmpathyOrEmotionCue("😭")).toBe(true);
    expect(isEmpathyOrEmotionCue("👍")).toBe(false);
    expect(isEmpathyOrEmotionCue("metric latency")).toBe(false);
    nextScore = 9;
    engine.recordHumanMessage(-1007);
    const empathyDec = await engine.evaluateTier2({
      chatId: -1007,
      mode: "social",
      botWakeName: "Cục Súc",
      speakerName: "@huynhnv135",
      text: "🥲",
      recentTurns: [],
      nowMs: t,
    });
    expect(empathyDec.action).toBe("CHIME_IN");

    // 5) Social enforces 30-min token bucket cap (max 3)
    nextScore = 9;
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < 3; i += 1) engine.recordHumanMessage(-1006);
      const r = await engine.evaluateTier2({
        chatId: -1006,
        mode: "social",
        botWakeName: "Cục Súc",
        speakerName: "@member",
        text: "Câu chuyện siêu thú vị vòng " + round + " cho cả nhóm cùng bàn!",
        recentTurns: [],
        nowMs: t + round * 1000,
      });
      expect(r.action).toBe("CHIME_IN");
    }
    for (let i = 0; i < 3; i += 1) engine.recordHumanMessage(-1006);
    const overBudget = await engine.evaluateTier2({
      chatId: -1006,
      mode: "social",
      botWakeName: "Cục Súc",
      speakerName: "@member",
      text: "Vòng thứ 4 trong cùng 30 phút phải bị chặn ngân sách!",
      recentTurns: [],
      nowMs: t + 5000,
    });
    expect(overBudget.action).toBe("SILENT");
    expect(overBudget.reason).toBe("budget_exhausted");

    // 6) Setting limitPer30MinOverride = "unlimited" bypasses the 30-min cap cleanly
    const unlimitedRes = await engine.evaluateTier2({
      chatId: -1006,
      mode: "social",
      limitPer30MinOverride: "unlimited",
      botWakeName: "Cục Súc",
      speakerName: "@member",
      text: "Vòng thứ 4 khi Admin mở unlimited vẫn nói bình thường!",
      recentTurns: [],
      nowMs: t + 6000,
    });
    expect(unlimitedRes.action).toBe("CHIME_IN");
  });
});
