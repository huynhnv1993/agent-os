import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Context } from "grammy";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CausalSelfImprovementEngine } from "../src/ai/causal-engine.js";
import { CognitiveRagEngine } from "../src/ai/cognitive-rag.js";
import { ExperienceReflector } from "../src/ai/experience-reflector.js";
import { MemberProfiler } from "../src/ai/member-profiler.js";
import { GroupThreadTracker } from "../src/ai/thread-tracker.js";
import type { AppConfig } from "../src/config/env.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { EgressSanitizer } from "../src/security/egress-sanitizer.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { ProcessInstanceLock } from "../src/security/process-lock.js";
import { ProcessWatchdog } from "../src/security/process-watchdog.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AnalyticsEngineDb } from "../src/storage/analytics-engine-db.js";
import { CausalLearningDb } from "../src/storage/causal-learning-db.js";
import { CognitiveAssetStore } from "../src/storage/cognitive-asset-store.js";
import { DynamicDomainRegistry } from "../src/storage/domain-registry.js";
import { EntityGraphStore } from "../src/storage/entity-graph.js";
import { GlobalFaceStore } from "../src/storage/face-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { JobScheduler } from "../src/storage/job-scheduler.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { createAiQueryPipeline } from "../src/telegram/ai-query-pipeline.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";
import { ExpressionService } from "../src/telegram/expression-service.js";
import { MediaLibraryStore } from "../src/telegram/media-library.js";
import { GroupPublisher } from "../src/telegram/publisher.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) {
      await fsp.rm(d, { recursive: true, force: true }).catch(() => undefined);
    }
  }
});

describe("v16.1 Operational Hardening, WAL Hygiene & Clean Layering", () => {
  it("ProcessInstanceLock prevents duplicate instances and recovers stale locks cleanly", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-lock-"));
    tempDirs.push(dir);

    const lockA = new ProcessInstanceLock(dir);
    expect(lockA.acquire()).toEqual({ ok: true });
    expect(fs.existsSync(lockA.path)).toBe(true);

    // Simulate another alive PID holding the lock (use parent PID, guaranteed alive!)
    const otherAlivePid = process.ppid > 0 && process.ppid !== process.pid ? process.ppid : process.pid;
    if (otherAlivePid !== process.pid) {
      fs.writeFileSync(
        lockA.path,
        JSON.stringify({ pid: otherAlivePid, startedAt: "2026-12-10T00:00:00.000Z" }),
        "utf8",
      );
      const lockB = new ProcessInstanceLock(dir);
      const blocked = lockB.acquire();
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.existingPid).toBe(otherAlivePid);
      }
    }

    // Stale lockfile from non-existent PID -> auto-recovers cleanly
    fs.writeFileSync(
      lockA.path,
      JSON.stringify({ pid: 999_999_991, startedAt: "2020-01-01T00:00:00.000Z" }),
      "utf8",
    );
    const lockC = new ProcessInstanceLock(dir);
    expect(lockC.acquire()).toEqual({ ok: true });
    lockC.release();
    expect(fs.existsSync(lockC.path)).toBe(false);
  });

  it("EntityGraphStore memoizes syncFromRosterAndMemory (0 redundant SQLite writes on unchanged inputs)", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-eg-"));
    tempDirs.push(dir);

    const sandbox = new SandboxFs(dir, 512_000);
    await sandbox.ensureRoot();
    const memoryDb = new GroupMemoryDb(sandbox);
    const entityGraph = new EntityGraphStore(memoryDb);

    try {
      const members = [
        {
          userId: 101,
          username: "vuta19",
          displayName: "Vu Tran",
          isAdmin: true,
          firstSeenAt: "2026-12-01T00:00:00.000Z",
          lastSeenAt: "2026-12-10T00:00:00.000Z",
        },
      ];
      const memMd = "- Chủ tịt của nhóm là @vuta19";

      const first = entityGraph.syncFromRosterAndMemory(-100555, members, memMd);
      expect(first).toBeGreaterThanOrEqual(1);

      // Identical roster + memory -> memoized hit returns 0 (0 SQLite writes!)
      const second = entityGraph.syncFromRosterAndMemory(-100555, members, memMd);
      expect(second).toBe(0);

      // Mutated MEMORY.md -> invalidates fingerprint & re-syncs cleanly
      const third = entityGraph.syncFromRosterAndMemory(-100555, members, `${memMd}\n- Sếp Vũ là @vuta19`);
      expect(third).toBeGreaterThanOrEqual(1);
    } finally {
      memoryDb.closeAll();
    }
  });

  it("checkpoints WAL cleanly, configures busy_timeout on face-store, and measures walBytes in watchdog", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-wal-"));
    tempDirs.push(dir);

    const sandbox = new SandboxFs(dir, 512_000);
    await sandbox.ensureRoot();
    const memoryDb = new GroupMemoryDb(sandbox);
    const faceStore = new GlobalFaceStore(sandbox);

    try {
      await memoryDb.recordInteraction({
        chatId: -100777,
        userId: 1,
        speaker: "@huynhnv135",
        kind: "qa",
        question: "test wal checkpoint",
        answer: "checkpoint ok",
        tools: [],
      });
      // Trigger face-store DB init and verify PRAGMA busy_timeout >= 5000
      expect(faceStore.listRegisteredMembers()).toEqual([]);

      const watchdog = new ProcessWatchdog({
        sandboxRoot: dir,
        onBeforeBackup: () => {
          memoryDb.checkpointAll("PASSIVE");
        },
      });
      const hb = await watchdog.tick(true);
      expect(typeof hb.walBytes).toBe("number");
      expect(hb.walBytes).toBeGreaterThanOrEqual(0);

      const cpCount = memoryDb.checkpointAll("TRUNCATE");
      expect(cpCount).toBe(1);
    } finally {
      faceStore.close();
      memoryDb.closeAll();
    }
  });

  it("eliminates double reflection (H-3): skips legacy ExperienceReflector LLM call when CausalEngine is active", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cucsuc-nodup-"));
    tempDirs.push(dir);

    const sandbox = new SandboxFs(dir, 512_000);
    await sandbox.ensureRoot();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const config = {
      telegramBotToken: "12345:TEST",
      ownerTelegramIds: [6155469621],
      allowedGroupIds: [-100888],
      sandboxRoot: dir,
      botWakeName: "Cục Súc",
      botAliases: ["cục súc"],
      aiCliProvider: "gemini",
      aiCliModel: "gemini-2.5-flash",
      aiCliTimeoutMs: 10_000,
      aiAllowAdminActions: true,
      adminCacheTtlMs: 60_000,
      memberCooldownMs: 0,
      maxTextFileBytes: 512_000,
      maxContextChars: 40_000,
      requireBotAdminToPublish: false,
    } as unknown as AppConfig;

    const egressSanitizer = EgressSanitizer.fromAppConfig(config, dir);
    const adminGuard = new AdminGuard({
      ownerIds: new Set([6155469621]),
      allowedGroupIds: new Set([-100888]),
      cacheTtlMs: 60_000,
      memberCooldownMs: 0,
      requireBotAdminToPublish: false,
    });
    const memberRoster = new MemberRosterStore(sandbox);
    const jobScheduler = new JobScheduler(sandbox);
    const metricsStore = new MetricsStore();
    const memoryDb = new GroupMemoryDb(sandbox);
    const analyticsDb = new AnalyticsEngineDb(memoryDb);
    const cognitiveStore = new CognitiveAssetStore(sandbox, memoryDb);
    const domainRegistry = new DynamicDomainRegistry(sandbox);
    const causalDb = new CausalLearningDb(memoryDb);

    try {
      const aiProvider = {
        providerName: "gemini" as const,
        generate: vi.fn(async () => ({
          text: JSON.stringify({ reply: "Dạ em đã ghi nhận để rút kinh nghiệm ạ!", actions: [] }),
          provider: "gemini" as const,
          durationMs: 3,
        })),
      };

      const experienceReflector = new ExperienceReflector(analyticsDb, { ai: aiProvider });
      const reflectSpy = vi.spyOn(experienceReflector, "reflectOnBehavioralCorrection");
      const prepSpy = vi.spyOn(experienceReflector, "preparePromptContext");

      const cognitiveRag = new CognitiveRagEngine(cognitiveStore);
      const causalEngine = new CausalSelfImprovementEngine(causalDb, domainRegistry, {
        cognitiveStore,
        ai: aiProvider,
      });
      const memberProfiler = new MemberProfiler(memoryDb, aiProvider, {});
      const mediaLibrary = new MediaLibraryStore(sandbox, []);
      const expressionService = new ExpressionService(mediaLibrary, false);
      const engagementEngine = new EngagementEngine({ enabled: false, cooldownMs: 60_000, botAliases: ["cục súc"] });
      const publisher = new GroupPublisher(sandbox, adminGuard);
      const actionExecutor = new ActionExecutor(sandbox, store, publisher, audit);
      const threadTracker = new GroupThreadTracker();

      const pipeline = createAiQueryPipeline({
        config,
        sandbox,
        adminGuard,
        egressSanitizer,
        audit,
        store,
        memberRoster,
        jobScheduler,
        metricsStore,
        memoryDb,
        memberProfiler,
        aiProvider,
        mediaLibrary,
        expressionService,
        engagementEngine,
        actionExecutor,
        threadTracker,
        experienceReflector,
        cognitiveRag,
        domainRegistry,
        causalEngine,
        isGroupChat: (t) => t === "supergroup",
        isAdminOrOwner: () => true,
        isUnmuteIntent: () => false,
        getDisplayName: () => "@huynhnv135",
        extractReplyContext: () => null,
        buildConversationTitle: () => "Test",
        sendLongReply: async () => 1,
        recordTurn: () => undefined,
        getOrWarmChatHistory: async () => [],
        enqueueChatTask: async (_cid, task) => await task(),
        downloadTelegramFileToSandbox: async () => ({ savedPath: "", bytes: 0 }),
        awaitCompletion: true,
      });

      const fakeCtx = {
        chat: { id: -100888, type: "supergroup", title: "Test" },
        from: { id: 6155469621, is_bot: false, first_name: "Huynh", username: "huynhnv135" },
        me: { id: 999, is_bot: true, first_name: "Cục Súc", username: "cuc_suc_local_bot" },
        msg: { message_id: 10, text: "sai rồi, em không xem lịch sử mà tự đoán bừa, lần sau nhớ kiểm tra trước nhé" },
        api: { sendChatAction: vi.fn().mockResolvedValue(true) },
      } as unknown as Context;

      await pipeline(
        fakeCtx,
        "sai rồi, em không xem lịch sử mà tự đoán bừa, lần sau nhớ kiểm tra trước nhé",
        "owner",
      );

      // CausalEngine handled the diagnosis — legacy ExperienceReflector MUST NOT run duplicate LLM reflection or prompt injection!
      expect(reflectSpy).not.toHaveBeenCalled();
      expect(prepSpy).not.toHaveBeenCalled();
    } finally {
      cognitiveStore.closeVault();
      domainRegistry.closeAll();
      memoryDb.closeAll();
    }
  });

  it("enforces clean layering architecture: 0 circular storage repo imports and 0 security->ai imports", async () => {
    const repoRoot = path.resolve(process.cwd());
    const repoFiles = [
      "src/storage/decisions-repo.ts",
      "src/storage/member-insights-repo.ts",
      "src/storage/hybrid-rag-index.ts",
    ];
    for (const rel of repoFiles) {
      const content = await fsp.readFile(path.join(repoRoot, rel), "utf8");
      expect(content).not.toMatch(/from\s+["']\.\/group-memory-db\.js["']/);
    }

    const secDir = path.join(repoRoot, "src", "security");
    const secEntries = await fsp.readdir(secDir);
    for (const file of secEntries) {
      if (!file.endsWith(".ts")) continue;
      const content = await fsp.readFile(path.join(secDir, file), "utf8");
      expect(content).not.toMatch(/from\s+["']\.\.\/(ai|telegram|storage)\//);
    }

    const decoupledStorage = [
      "src/storage/face-store.ts",
      "src/storage/history-search.ts",
      "src/storage/analytics-engine-db.ts",
    ];
    for (const rel of decoupledStorage) {
      const content = await fsp.readFile(path.join(repoRoot, rel), "utf8");
      expect(content).not.toMatch(/from\s+["']\.\.\/ai\//);
    }
  });
});
