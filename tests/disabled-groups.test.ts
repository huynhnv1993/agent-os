import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Api } from "telegram";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config/env.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { BotBridgeGuard } from "../src/security/bot-bridge-guard.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { JobScheduler } from "../src/storage/job-scheduler.js";
import { createBotApp, type BotApp } from "../src/telegram/bot.js";
import { MtprotoReadOnlyObserver } from "../src/telegram/mtproto-observer.js";

const dirs: string[] = [];
const apps: BotApp[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) {
    app.aiProvider.close();
    app.cognitiveStore.closeVault();
    app.domainRegistry.closeAll();
    app.faceStore.close();
    app.memoryDb.closeAll();
  }
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

async function sandbox() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-disabled-"));
  dirs.push(dir);
  const store = new SandboxFs(dir);
  await store.ensureRoot();
  return store;
}

function guard(allowed: number[] = []) {
  return new AdminGuard({ ownerIds: new Set([1]), allowedGroupIds: new Set(allowed), disabledGroupIds: new Set([-1001]), cacheTtlMs: 1000, memberCooldownMs: 0 });
}

describe("Temporary disabled groups", () => {
  it.each([{ allowed: [] }, { allowed: [-1001, -1002] }])("denies disabled groups even with an allowlist or owner, leaving others usable: $allowed", async ({ allowed }) => {
    const policy = guard(allowed);
    const api = { getChatMember: vi.fn() };
    expect([policy.isGroupAllowed(-1001), policy.isGroupAllowed(-1002)]).toEqual([false, true]);
    expect(await policy.resolveCallerRole(api, "supergroup", -1001, 1)).toBe("denied");
    expect(await policy.resolveCallerRole(api, "private", 1, 1)).toBe("owner");
    expect(api.getChatMember).not.toHaveBeenCalled();
  });

  it("drops Bot API commands before AI, replies, or transcripts and excludes observer ingestion", async () => {
    const storage = await sandbox();
    const config = loadConfig({ TELEGRAM_BOT_TOKEN: "123456789:TEST_TOKEN", SANDBOX_ROOT: storage.rootDir, AI_CLI_PROVIDER: "openai-compatible", OPENAI_API_KEY: "test", IMAGE_GEN_PROVIDER: "pollinations", MTPROTO_ENABLED: "false", DISABLED_GROUP_IDS: "-1001", AUTO_SUMMARY_ENABLED: "true" });
    const app = await createBotApp(config);
    apps.push(app);
    app.bot.botInfo = { id: 7, is_bot: true, first_name: "Test", username: "test_bot", can_join_groups: true, can_read_all_group_messages: true, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false };
    const calls: string[] = [];
    app.bot.api.config.use(async (_prev, method) => { calls.push(method); throw new Error("Unexpected Telegram request"); });
    const generate = vi.spyOn(app.aiProvider, "generate");
    await app.bot.handleUpdate({ update_id: 1, message: { message_id: 1, date: 1, chat: { id: -1001, type: "supergroup", title: "Disabled fixture" }, from: { id: 1, is_bot: false, first_name: "Tester" }, text: "/ask read history", entities: [{ type: "bot_command", offset: 0, length: 4 }] } });
    await app.observer.observe({ chatId: -1001, userId: 1, speaker: "Tester", kind: "text", content: "Do not process this message" });
    expect(await app.observer.flushGroup(-1001)).toEqual({ summarizedCount: 0, compacted: false });
    expect(generate).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(await storage.exists(".bot/groups/m1001")).toBe(false);
  });

  it("drops MTProto events before fetching sender details or invoking ingestion callbacks", async () => {
    const onAnyGroupMessage = vi.fn();
    const onExternalBotMessage = vi.fn();
    const observer = new MtprotoReadOnlyObserver({ apiId: 1, apiHash: "fixture", sessionString: "", guard: new BotBridgeGuard({ mode: "passive", watchedBotUsernames: new Set(), maxConsecutiveBotReplies: 1, botCooldownMs: 1000 }), isGroupAllowed: (id) => guard().isGroupAllowed(id), onAnyGroupMessage, onExternalBotMessage });
    const getSender = vi.fn();
    const event = { message: { peerId: new Api.PeerChat({ chatId: 1001n as never }), getSender } };
    await (observer as unknown as { handleNewMessage(event: unknown): Promise<void> }).handleNewMessage(event);
    expect(getSender).not.toHaveBeenCalled();
    expect(onAnyGroupMessage).not.toHaveBeenCalled();
    expect(onExternalBotMessage).not.toHaveBeenCalled();
  });

  it("excludes disabled group data from backfill/profiling discovery without deleting it", async () => {
    const storage = await sandbox();
    for (const id of [-1001, -1002]) await storage.writeTextFile(`.bot/groups/m${-id}/keep.txt`, "unchanged");
    const db = new GroupMemoryDb(storage, { isGroupAllowed: (id) => guard().isGroupAllowed(id) });
    try {
      expect(await db.listKnownGroupIds()).toEqual([-1002]);
      expect(() => db.getGroupDatabase(-1001)).toThrow("disabled");
      const backfill = vi.spyOn(db, "backfillFromTranscripts").mockResolvedValue({ scanned: 0, imported: 0, skippedNoise: 0, skippedDuplicate: 0 } as never);
      await db.backfillAllGroups();
      expect(backfill.mock.calls.map(([id]) => id)).toEqual([-1002]);
      expect(await storage.readTextFile(".bot/groups/m1001/keep.txt")).toBe("unchanged");
    } finally { db.closeAll(); }
  });

  it("skips disabled jobs without marking them run, and resumes them after configuration is restored", async () => {
    const storage = await sandbox();
    const writer = new JobScheduler(storage);
    for (const chatId of [-1001, -1002]) await writer.createJob({ chatId, time: "08:15", repeat: "daily", mode: "text", prompt: "Fixture", createdBy: "test" });
    const before = await storage.readTextFile(".bot/groups/m1001/JOBS.json");
    const scheduler = new JobScheduler(storage, { isChatEnabled: (id) => guard().isGroupAllowed(id) });
    const execute = vi.fn(async () => undefined);
    scheduler.setExecutor(execute);
    const now = new Date("2026-12-10T01:15:00.000Z");
    expect(await scheduler.tick(now)).toBe(1);
    expect(execute.mock.calls.map(([job]) => job.chatId)).toEqual([-1002]);
    await expect.poll(() => storage.readTextFile(".bot/groups/m1002/JOBS.json")).toMatch(/"lastStatus":\s*"ok"/);
    expect(await storage.readTextFile(".bot/groups/m1001/JOBS.json")).toBe(before);
    await expect(scheduler.runJobNow(-1001, "any")).rejects.toThrow("disabled");
    const resumed = new JobScheduler(storage);
    resumed.setExecutor(execute);
    expect(await resumed.tick(now)).toBe(1);
    expect(execute.mock.calls.map(([job]) => job.chatId)).toEqual([-1002, -1001]);
    await expect.poll(() => storage.readTextFile(".bot/groups/m1001/JOBS.json")).toMatch(/"lastStatus":\s*"ok"/);
  });
});
