export type BotObserverMode = "observe_only" | "reply_with_cap";

export interface BotBridgeGuardOptions {
  mode: BotObserverMode;
  watchedBotUsernames: Set<string>;
  selfBotUsername?: string | undefined;
  maxConsecutiveBotReplies: number;
  botCooldownMs: number;
  maxDedupEntries?: number | undefined;
}

export interface BotBridgeDecision {
  action: "ignore" | "observe_only" | "reply_allowed";
  reason: string;
}

/**
 * Anti-loop circuit breaker for external bot messages observed via MTProto.
 * Guarantees two bots can never enter an infinite reply loop:
 *  1) Strict username whitelist (never processes our own bot).
 *  2) LRU chatId:messageId deduplication.
 *  3) Max consecutive replies cap per group (resets ONLY when a human posts).
 *  4) Dedicated bot-to-bot reply cooldown.
 */
export class BotBridgeGuard {
  private readonly mode: BotObserverMode;
  private readonly watchedBotUsernames: Set<string>;
  private selfBotUsername: string | undefined;
  private readonly maxConsecutiveBotReplies: number;
  private readonly botCooldownMs: number;
  private readonly maxDedupEntries: number;

  private readonly seenMessages = new Set<string>();
  private readonly consecutiveReplies = new Map<number, number>();
  private readonly lastReplyAt = new Map<number, number>();

  constructor(options: BotBridgeGuardOptions) {
    this.mode = options.mode;
    this.watchedBotUsernames = new Set(
      [...options.watchedBotUsernames].map((u) => u.trim().replace(/^@/, "").toLowerCase()).filter(Boolean),
    );
    this.selfBotUsername = options.selfBotUsername?.trim().replace(/^@/, "").toLowerCase();
    this.maxConsecutiveBotReplies = options.maxConsecutiveBotReplies;
    this.botCooldownMs = options.botCooldownMs;
    this.maxDedupEntries = options.maxDedupEntries ?? 500;
  }

  public setSelfBotUsername(username: string | undefined): void {
    this.selfBotUsername = username?.trim().replace(/^@/, "").toLowerCase();
  }

  public isWatchedBot(username: string | undefined): boolean {
    if (!username) return false;
    const normalized = username.trim().replace(/^@/, "").toLowerCase();
    if (!normalized) return false;
    if (this.selfBotUsername && normalized === this.selfBotUsername) {
      return false;
    }
    if (this.watchedBotUsernames.has("*")) {
      // Fail-closed until we know our own bot username so we can never self-echo
      return Boolean(this.selfBotUsername);
    }
    return this.watchedBotUsernames.has(normalized);
  }

  /**
   * Called whenever a real human member posts in the group.
   * Resets the consecutive bot-to-bot reply counter so the circuit re-arms cleanly.
   */
  public recordHumanMessage(chatId: number): void {
    this.consecutiveReplies.set(chatId, 0);
  }

  public getConsecutiveBotReplies(chatId: number): number {
    return this.consecutiveReplies.get(chatId) ?? 0;
  }

  public evaluate(
    chatId: number,
    botUsername: string | undefined,
    messageId: number,
    addressedToUs: boolean,
    now = Date.now(),
  ): BotBridgeDecision {
    if (!this.isWatchedBot(botUsername)) {
      return { action: "ignore", reason: "Bot username not in WATCHED_BOT_USERNAMES whitelist" };
    }

    const dedupKey = `${chatId}:${messageId}`;
    if (this.seenMessages.has(dedupKey)) {
      return { action: "ignore", reason: "Duplicate message_id already processed" };
    }
    this.seenMessages.add(dedupKey);
    if (this.seenMessages.size > this.maxDedupEntries) {
      const oldest = this.seenMessages.values().next().value;
      if (oldest !== undefined) {
        this.seenMessages.delete(oldest);
      }
    }

    if (this.mode === "observe_only") {
      return { action: "observe_only", reason: "Observer mode is observe_only" };
    }

    if (!addressedToUs) {
      return { action: "observe_only", reason: "External bot message did not address us" };
    }

    const currentStreak = this.consecutiveReplies.get(chatId) ?? 0;
    if (currentStreak >= this.maxConsecutiveBotReplies) {
      return {
        action: "observe_only",
        reason: `Anti-loop cap reached (${currentStreak}/${this.maxConsecutiveBotReplies} consecutive bot replies; waiting for human message)`,
      };
    }

    const lastAt = this.lastReplyAt.get(chatId);
    if (lastAt !== undefined && now - lastAt < this.botCooldownMs) {
      return {
        action: "observe_only",
        reason: `Bot-to-bot cooldown active (${Math.ceil((this.botCooldownMs - (now - lastAt)) / 1000)}s remaining)`,
      };
    }

    return { action: "reply_allowed", reason: "Passed whitelist, dedup, cap, and cooldown checks" };
  }

  /**
   * Records that our bot actually sent a reply triggered by an external bot message.
   */
  public recordBotReplySent(chatId: number, now = Date.now()): void {
    const next = (this.consecutiveReplies.get(chatId) ?? 0) + 1;
    this.consecutiveReplies.set(chatId, next);
    this.lastReplyAt.set(chatId, now);
  }
}
