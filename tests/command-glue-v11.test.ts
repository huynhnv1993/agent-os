import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Bot, Context } from "grammy";
import { afterEach, describe, expect, it } from "vitest";
import { AuditLogger } from "../src/security/audit-logger.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { WorkspaceDiskGc } from "../src/storage/disk-gc.js";
import { EntityGraphStore } from "../src/storage/entity-graph.js";
import { GlobalFaceStore } from "../src/storage/face-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { LessonQueueStore } from "../src/storage/lesson-queue.js";
import { MediaMemoryStore } from "../src/storage/media-memory.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { handleSearchPhotosAction } from "../src/telegram/actions/photo-search-action.js";
import type { ActionObservation } from "../src/telegram/actions/types.js";
import { registerFaceCommands } from "../src/telegram/face-commands.js";
import { FaceConsentManager } from "../src/telegram/face-consent.js";
import { registerHealthCommand } from "../src/telegram/health-command.js";
import { registerIntelligenceCommands } from "../src/telegram/intelligence-commands.js";
import { registerWorkspaceAdminCommands } from "../src/telegram/workspace-admin-commands.js";

const tempDirs: string[] = [];

async function makeTempSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-v11-w2-"));
  tempDirs.push(dir);
  return new SandboxFs(dir);
}

/**
 * Lightweight mock grammY Bot capturing registered command/callback handlers so
 * command-glue modules (`face-commands`, `intelligence-commands`, `health-command`,
 * `workspace-admin-commands`) can be tested deterministically with zero Telegram network calls.
 */
function createMockBot() {
  const commands = new Map<string, (ctx: Context) => Promise<void>>();
  const bot = {
    command: (name: string | string[], handler: (ctx: Context) => Promise<void>) => {
      for (const n of Array.isArray(name) ? name : [name]) {
        commands.set(n, handler);
      }
    },
    callbackQuery: () => undefined,
    on: () => undefined,
  } as unknown as Bot;
  return { bot, commands };
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("Wave 2 Command Glue & Modular Action Handlers", () => {
  it("tests /health, /ls, /face list|guard, /lessons, and /decisions command glue deterministically", async () => {
    const sandbox = await makeTempSandbox();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const metrics = new MetricsStore(sandbox);
    const diskGc = new WorkspaceDiskGc(sandbox.rootDir);
    const memoryDb = new GroupMemoryDb(sandbox);
    const lessonQueue = new LessonQueueStore(memoryDb);
    const faceStore = new GlobalFaceStore(sandbox);
    const faceConsent = new FaceConsentManager(new Set([6155]));
    const roster = new MemberRosterStore(sandbox);

    const { bot, commands } = createMockBot();
    const replies: string[] = [];
    const sendLongReply = async (_ctx: Context, text: string) => {
      replies.push(text);
    };

    registerHealthCommand(bot, {
      metricsStore: metrics,
      diskGc,
      getMtprotoRunning: () => true,
      providerName: "agy",
      resolveRoleOrNotify: async () => "owner",
      sendLongReply,
    });

    registerWorkspaceAdminCommands(bot, {
      sandbox,
      store,
      audit,
      historySearch: { search: async () => [] } as never,
      ledgerStore: { formatSummary: async () => "empty", addBill: async () => ({}) } as never,
      metricsStore: metrics,
      aiProvider: { getActiveWorkerCount: () => 1, hasFailoverProvider: false } as never,
      resolveRoleOrNotify: async () => "owner",
      sendLongReply,
      getDisplayName: () => "@huynhnv135",
      enqueueChatTask: async (_cid, task) => task(),
    });

    registerFaceCommands(bot, {
      faceIdEngine: { modelName: "mock", isReady: true, extractFaces: async () => [], dispose: async () => undefined },
      faceStore,
      faceConsent,
      store,
      memberRoster: roster,
      adminGuard: {} as never,
      sandbox,
      audit,
      resolveRoleOrNotify: async () => "owner",
      sendLongReply,
      getDisplayName: () => "@huynhnv135",
      downloadPhotoToTemp: async () => ({ savedPath: "", absPath: "" }),
    });

    registerIntelligenceCommands(bot, {
      store,
      memoryDb,
      memberProfiler: {} as never,
      datasetExporter: {} as never,
      lessonQueue,
      audit,
      resolveRoleOrNotify: async () => "owner",
      sendLongReply,
      getDisplayName: () => "@huynhnv135",
      enqueueChatTask: async (_cid, task) => task(),
    });

    const baseCtx = (match: string) =>
      ({
        chat: { id: -100777, type: "supergroup" },
        from: { id: 6155, username: "huynhnv135", first_name: "Huynh" },
        match,
        reply: async (text: string) => {
          replies.push(text);
        },
      }) as unknown as Context;

    // 1. /health
    await commands.get("health")!(baseCtx(""));
    expect(replies.at(-1)).toContain("BÁO CÁO SỨC KHỎE HỆ THỐNG");

    // 2. /ls blocks .bot/ in group chat even for owner!
    await commands.get("ls")!(baseCtx(".bot"));
    expect(replies.at(-1)).toContain("❌ Lỗi /ls");

    // 3. /face list
    await commands.get("face")!(baseCtx("list"));
    expect(replies.at(-1)).toContain("Chưa có thành viên nào đăng ký");

    // 4. /lessons
    lessonQueue.enqueueCandidate(-100777, {
      triggerUserId: 6155,
      triggerSpeaker: "@huynhnv135",
      userFeedback: "Lần sau đừng tag username khi trả lời",
    });
    await commands.get("lessons")!(baseCtx(""));
    expect(replies.at(-1)).toContain("Đề xuất bài học");

    // 5. /decisions
    await memoryDb.addDecisions(-100777, [
      { kind: "commitment", summary: "Hoàn thành SDK tuần này", ownerName: "@vuta19", confidence: 0.9 },
    ]);
    await commands.get("decisions")!(baseCtx(""));
    expect(replies.at(-1)).toContain("Hoàn thành SDK tuần này");

    faceStore.close();
    memoryDb.closeAll();
  });

  it("returns MTProto photo candidates with subject evidence and waits for a separate publish action", async () => {
    const sandbox = await makeTempSandbox();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const memoryDb = new GroupMemoryDb(sandbox);
    const entityGraph = new EntityGraphStore(memoryDb);
    const mediaMemory = new MediaMemoryStore(memoryDb);

    entityGraph.upsertPersonEntity(-100888, {
      userId: 7918,
      username: "vuta19",
      displayName: "Vu Tran",
      extraAliases: ["chủ tịt"],
    });

    mediaMemory.recordPhoto(-100888, {
      telegramFileId: "mtproto:-100888:4321",
      messageId: 4321,
      senderUserId: 6155,
      senderName: "@huynhnv135",
      caption: "ảnh đi hội nghị cùng chủ tịt",
      sceneSummary: "Ảnh 2 người đứng trước hội trường",
      detectedMemberIds: [7918],
      detectedMemberTags: ["@vuta19 (Vu Tran)"],
      faceCount: 2,
    });

    const sentPhotos: Array<{ chatId: number; photo: unknown; caption?: string }> = [];
    const fakeApi = {
      sendPhoto: async (chatId: number, photo: unknown, opts?: { caption?: string }) => {
        sentPhotos.push({ chatId, photo, caption: opts?.caption });
        return {};
      },
      sendMessage: async () => ({}),
    } as never;

    const observations: ActionObservation[] = [];
    await handleSearchPhotosAction(
      { type: "search_photos", query: "ảnh hội nghị có chủ tịt", limit: 2 },
      {
        api: fakeApi,
        botId: 1,
        chatId: -100888,
        isGroupChat: true,
        userId: 6155,
        username: "huynhnv135",
        displayName: "Huynh",
        role: "owner",
      },
      {
        sandbox,
        store,
        publisher: {} as never,
        audit,
        entityGraph,
        mediaMemory,
        downloadMtprotoPhoto: async (cid, mid) =>
          cid === -100888 && mid === 4321 ? Buffer.alloc(512, 0xff) : null,
      },
      { lines: [], observations, isAdmin: true },
    );

    expect(sentPhotos).toEqual([]);
    expect(observations[0]).toMatchObject({ tool: "search_photos", availableActions: ["publish_media"] });
    expect(JSON.parse(observations[0]!.output)).toMatchObject({
      outcome: "candidates_found", published: false,
      candidates: [{ messageId: 4321, sender: { userId: 6155 }, evidence: { subjectUserIds: [7918] } }],
    });

    memoryDb.closeAll();
  });
});
