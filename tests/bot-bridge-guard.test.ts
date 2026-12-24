import bigInt from "big-integer";
import { Api } from "telegram";
import { describe, expect, it } from "vitest";
import { BotBridgeGuard } from "../src/security/bot-bridge-guard.js";
import { peerToBotApiChatId } from "../src/telegram/mtproto-observer.js";

describe("BotBridgeGuard (Anti-Loop Circuit Breaker)", () => {
  it("enforces whitelist, blocks self bot, and deduplicates message_ids", () => {
    const guard = new BotBridgeGuard({
      mode: "reply_with_cap",
      watchedBotUsernames: new Set(["dndvn_bot"]),
      selfBotUsername: "cuc_suc_local_bot",
      maxConsecutiveBotReplies: 2,
      botCooldownMs: 15_000,
    });

    expect(guard.evaluate(-1001, "random_bot", 1, true, 1000).action).toBe("ignore");
    expect(guard.evaluate(-1001, "cuc_suc_local_bot", 2, true, 1000).action).toBe("ignore");
    expect(guard.evaluate(-1001, "dndvn_bot", 10, true, 1000).action).toBe("reply_allowed");
    // Same messageId must be deduplicated
    expect(guard.evaluate(-1001, "dndvn_bot", 10, true, 2000).action).toBe("ignore");
  });

  it("caps consecutive bot replies at 2 until a human message resets the circuit", () => {
    const guard = new BotBridgeGuard({
      mode: "reply_with_cap",
      watchedBotUsernames: new Set(["@dndvn_bot"]),
      maxConsecutiveBotReplies: 2,
      botCooldownMs: 5_000,
    });

    // Turn 1 allowed
    expect(guard.evaluate(-1001, "dndvn_bot", 101, true, 10_000).action).toBe("reply_allowed");
    guard.recordBotReplySent(-1001, 10_000);

    // Within 5s cooldown -> observe_only
    expect(guard.evaluate(-1001, "dndvn_bot", 102, true, 12_000).action).toBe("observe_only");

    // Turn 2 after cooldown -> allowed
    expect(guard.evaluate(-1001, "dndvn_bot", 103, true, 16_000).action).toBe("reply_allowed");
    guard.recordBotReplySent(-1001, 16_000);

    // Turn 3 hits consecutive cap (2/2) -> blocked to observe_only even after cooldown!
    expect(guard.evaluate(-1001, "dndvn_bot", 104, true, 30_000).action).toBe("observe_only");

    // Human speaks -> resets counter -> allowed again
    guard.recordHumanMessage(-1001);
    expect(guard.evaluate(-1001, "dndvn_bot", 105, true, 31_000).action).toBe("reply_allowed");
  });

  it("respects observe_only mode and unaddressed messages", () => {
    const guard = new BotBridgeGuard({
      mode: "observe_only",
      watchedBotUsernames: new Set(["dndvn_bot"]),
      maxConsecutiveBotReplies: 2,
      botCooldownMs: 0,
    });

    expect(guard.evaluate(-1001, "dndvn_bot", 1, true, 1000).action).toBe("observe_only");
  });

  it("supports wildcard '*' to hear all external bots while always blocking self bot", () => {
    const guardNoSelf = new BotBridgeGuard({
      mode: "reply_with_cap",
      watchedBotUsernames: new Set(["*"]),
      maxConsecutiveBotReplies: 2,
      botCooldownMs: 0,
    });
    // Fail-closed until self username is initialized
    expect(guardNoSelf.isWatchedBot("hermes_agent_bot")).toBe(false);

    guardNoSelf.setSelfBotUsername("cuc_suc_local_bot");
    expect(guardNoSelf.isWatchedBot("hermes_agent_bot")).toBe(true);
    expect(guardNoSelf.isWatchedBot("dndvn_bot")).toBe(true);
    expect(guardNoSelf.isWatchedBot("cuc_suc_local_bot")).toBe(false);
  });
});

describe("peerToBotApiChatId", () => {
  it("converts MTProto PeerChannel and PeerChat to Bot API chat IDs", () => {
    const supergroup = new Api.PeerChannel({ channelId: bigInt("1234567890") });
    expect(peerToBotApiChatId(supergroup)).toBe(-1001234567890);

    const basicGroup = new Api.PeerChat({ chatId: bigInt("5581664132") });
    expect(peerToBotApiChatId(basicGroup)).toBe(-5581664132);

    const dmUser = new Api.PeerUser({ userId: bigInt("6155469621") });
    expect(peerToBotApiChatId(dmUser)).toBeNull();
  });
});
