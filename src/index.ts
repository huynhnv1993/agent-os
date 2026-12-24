import { startAdminActionWorker } from "./admin/action-worker.js";
import { executeAdminAction } from "./admin/action-executor.js";
import { ConsoleData } from "./admin/console-data.js";
import { createWorkflowAdapters } from "./admin/workflows.js";
import { EgressSanitizer } from "./security/egress-sanitizer.js";
import { ArchiveMemberProfiles } from "./admin/archive-member-profile.js";
import { ArchiveExtraction } from "./admin/archive-extraction.js";
import { ArchiveRagIndex } from "./admin/archive-rag.js";
import { startAdminConsole, type RunningAdminConsole } from "./admin/console-server.js";
import { MemberAvatarReader } from "./admin/member-avatar.js";
import { MemberIdentityReader } from "./admin/member-identity.js";
import { ensureDefaultActionPlaybooks } from "./ai/default-action-playbooks.js";
import { backfillGroupEmbeddings } from "./ai/local-embedder.js";
import { loadConfig } from "./config/env.js";
import { ProcessInstanceLock } from "./security/process-lock.js";
import { createBotApp } from "./telegram/bot.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const instanceLock = new ProcessInstanceLock(config.sandboxRoot);
  const lockRes = instanceLock.acquire();
  if (!lockRes.ok) {
    console.error(
      `⛔ Another bot instance is already running for this workspace (PID=${lockRes.existingPid}${lockRes.startedAt ? `, started=${lockRes.startedAt}` : ""}). Lockfile: ${instanceLock.path}`,
    );
    process.exit(1);
  }
  process.on("exit", () => instanceLock.release());

  const {
    bot,
    sandbox,
    memoryDb,
    cognitiveStore,
    cognitiveCompiler,
    domainRegistry,
    localEmbedder,
    localTranscriber,
    localFaceId,
    mlCoordinator,
    diskGc,
    metricsStore,
    processWatchdog,
    faceStore,
    memberProfiler,
    memoryConsolidator,
    memberRoster,
    observer,
    jobScheduler,
    aiProvider,
    modelSettings,
    botBridgeGuard,
    mtprotoObserver,
  } = await createBotApp(config);

  void localFaceId.prepareModelFiles().then(() => {
    console.log(`[FaceModels] Cache ready (${localFaceId.modelId}); inference remains lazy.`);
  }).catch(err => {
    metricsStore.recordSoftError("face_model_preparation", err);
    console.warn(`[FaceModels] Not ready: ${err instanceof Error ? err.message : String(err)}`);
  });

  await bot.init();
  botBridgeGuard.setSelfBotUsername(bot.botInfo.username);

  observer.start();
  jobScheduler.start();
  memoryConsolidator.start();
  diskGc.start();
  processWatchdog.start();

  let adminConsole: RunningAdminConsole | null = null;
  if (process.env.ADMIN_CONSOLE_ENABLED !== "false") {
    try {
      adminConsole = await startAdminConsole(sandbox, process.env as Record<string, string | undefined>, {
        modelSettings,
        chatModel: { generate: (prompt, options) => aiProvider.generateReadOnly(prompt, options.context) },
        sanitizer: EgressSanitizer.fromAppConfig(config, sandbox.rootDir),
        avatars: new MemberAvatarReader(process.env.TELEGRAM_BOT_TOKEN ?? "", fetch,
          mtprotoObserver ? (userId, scope, signal) => mtprotoObserver.readMemberAvatar(userId, scope, signal) : undefined),
        identities: new MemberIdentityReader(process.env.TELEGRAM_BOT_TOKEN ?? "", fetch,
          mtprotoObserver ? (userId, scope, signal) => mtprotoObserver.readMemberIdentity(userId, scope, signal) : undefined),
      });
      console.log(`🖥️  Admin Console: ${adminConsole.url}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[AdminConsole] Failed to auto-start: ${msg}`);
    }
  }

  const extraction = new ArchiveExtraction(sandbox,
    id => !config.disabledGroupIds?.has(id) && (!config.allowedGroupIds.size || config.allowedGroupIds.has(id)), aiProvider);
  const actionWorker = startAdminActionWorker({
    sandbox,
    workflows: createWorkflowAdapters(new ConsoleData(sandbox, {
      DISABLED_GROUP_IDS: [...(config.disabledGroupIds ?? [])].join(","), ALLOWED_GROUP_IDS: [...config.allowedGroupIds].join(","),
    }), aiProvider, EgressSanitizer.fromAppConfig(config, sandbox.rootDir)),
    onAction: (req, previous) => executeAdminAction(req, previous, {
      allowed: id => !config.disabledGroupIds?.has(id) && (!config.allowedGroupIds.size || config.allowedGroupIds.has(id)),
      pull: async (id, account) => {
        if (!mtprotoObserver) throw new Error("MTProto observer chưa bật; không thể pull lịch sử.");
        return mtprotoObserver.pullArchiveGroup(id, account);
      },
      index: id => backfillGroupEmbeddings(memoryDb, localEmbedder, { chatId: id }),
      indexArchive: req => new ArchiveRagIndex(sandbox,
        id => !config.disabledGroupIds?.has(id) && (!config.allowedGroupIds.size || config.allowedGroupIds.has(id))).execute(req),
      analyze: id => memberProfiler.analyzeGroup(id),
      extract: req => extraction.execute(req),
      profileMember: req => new ArchiveMemberProfiles(sandbox,
        id => !config.disabledGroupIds?.has(id) && (!config.allowedGroupIds.size || config.allowedGroupIds.has(id)), aiProvider).execute(req),
    }),
  });

  let shuttingDown = false;
  const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[Shutdown] Received ${signal}. Stopping bot gracefully...`);
    const stoppingActions = actionWorker.stop();
    adminConsole?.close();
    observer.stop();
    jobScheduler.stop();
    memoryConsolidator.stop();
    diskGc.stop();
    processWatchdog.stop();
    await mtprotoObserver?.stop();
    await stoppingActions;
    await localEmbedder.dispose();
    await localTranscriber.dispose();
    await localFaceId.dispose();
    faceStore.close();
    cognitiveStore.closeVault();
    domainRegistry.closeAll();
    aiProvider.close();
    memoryDb.closeAll();
    await bot.stop();
    instanceLock.release();
    process.exit(exitCode);
  };

  process.once("SIGINT", () => void shutdown("SIGINT", 0));
  process.once("SIGTERM", () => void shutdown("SIGTERM", 0));
  process.on("unhandledRejection", (reason) => {
    metricsStore.recordSoftError("process_unhandled_rejection", reason);
    const msg = reason instanceof Error ? reason.message : String(reason);
    console.error(`[ProcessGuard] Unhandled promise rejection (absorbed to keep bot alive): ${msg}`);
  });
  process.on("uncaughtException", (err) => {
    metricsStore.recordSoftError("process_uncaught_exception", err);
    const msg = err instanceof Error ? err.message : String(err);
    // Transient GramJS/network timeouts should not kill the entire bot; other uncaught errors shut down cleanly
    if (/\b(?:TIMEOUT|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN)\b/i.test(msg)) {
      console.error(`[ProcessGuard] Transient uncaught network exception (absorbed): ${msg}`);
      return;
    }
    console.error("[ProcessGuard] Fatal uncaught exception — initiating graceful shutdown:", err);
    void shutdown("uncaughtException", 1);
  });

  await bot.api.setMyCommands([
    { command: "help", description: `Hướng dẫn sử dụng bot ${config.botWakeName}` },
    { command: "ask", description: `Hỏi đáp AI với ${config.botWakeName}` },
    { command: "myrule", description: "Quản lý rule riêng của cá nhân bạn" },
    { command: "mymem", description: "Quản lý bộ nhớ riêng của cá nhân bạn" },
    { command: "myprofile", description: "Xem hồ sơ phong cách & tuỳ chọn riêng tư của bạn" },
    { command: "myalias", description: "Đặt biệt danh riêng để gọi bot" },
    { command: "groupalias", description: "[Admin] Đặt biệt danh chung cả nhóm gọi bot" },
    { command: "chatmode", description: "[Admin] Chế độ tương tác (strict/followup/lurker/social/party)" },
    { command: "voice", description: "[Admin] Bật/tắt viết text sau khi nghe voice (off/long/on)" },
    { command: "ambient", description: "[Admin] Lối tắt bật/tắt nói chuyện phiếm (on/off)" },
    { command: "postlink", description: "Đăng link vào nhóm (yêu cầu bot là Admin)" },
    { command: "postphoto", description: "Đăng ảnh vào nhóm" },
    { command: "draw", description: "Vẽ ảnh AI mới và gửi vào nhóm" },
    { command: "edit", description: "Chỉnh sửa ảnh (reply ảnh hoặc gửi ảnh kèm /edit)" },
    { command: "face", description: "Định danh khuôn mặt sinh trắc học & bảo vệ ảnh thành viên" },
    { command: "meme", description: "Gửi meme từ kho nhóm hoặc tự chế meme AI theo chủ đề" },
    { command: "gif", description: "Gửi ảnh GIF / sticker động biểu cảm" },
    { command: "savememe", description: "Lưu ảnh/GIF/sticker vào kho meme nhóm (reply)" },
    { command: "addpack", description: "Thêm bộ sticker Telegram cho bot" },
    { command: "express", description: "[Admin] Bật/tắt tự thả reaction & biểu cảm (on/off)" },
    { command: "mute", description: "[Admin] Khoá im lặng bot (12:00 / 30m / 2h / forever)" },
    { command: "unmute", description: "[Admin] Mở khoá im lặng cho bot nói lại" },
    { command: "jobs", description: "Xem danh sách lịch tự động (cronjob) của nhóm" },
    { command: "job", description: "[Admin] Tạo/chạy thử/tạm dừng lịch tự động cho nhóm" },
    { command: "deljob", description: "[Admin] Xóa lịch tự động theo mã job" },
    { command: "poll", description: "Tạo bình chọn nhanh trong nhóm (/poll Câu hỏi | A | B)" },
    { command: "search", description: "Tìm kiếm trực tiếp trên Internet" },
    { command: "find", description: "Tìm lại tin nhắn/link cũ trong lịch sử nhóm" },
    { command: "bill", description: "Chia tiền ăn/cafe và xem sổ quỹ nhóm" },
    { command: "members", description: "Xem danh sách thành viên đã ghi nhận của nhóm" },
    { command: "metrics", description: "Xem thống kê hiệu năng, độ trễ & công cụ của bot" },
    { command: "health", description: "[Admin] Kiểm tra sức khỏe RAM/Disk, Local ML LRU & lỗi nền" },
    { command: "model", description: "[Admin] Xem hoặc đổi model AI chính cho nhóm (agy/proxy)" },
    { command: "profile", description: "[Admin] Xem hồ sơ phân tích sâu của 1 thành viên" },
    { command: "topchat", description: "Bảng xếp hạng tương tác nhóm (today/yesterday/7d/30d)" },
    { command: "grouppulse", description: "[Admin] Xem nhịp đập nhóm, Social Graph & khung giờ vàng" },
    { command: "ragdebug", description: "[Admin] Soi kết quả Hybrid RAG (BM25 + Vector + Rewrite)" },
    { command: "decisions", description: "Xem & quản lý quyết định/kèo đã chốt của nhóm" },
    { command: "lessons", description: "[Admin] Duyệt bài học L1 & xem kinh nghiệm tự rút ra L2" },
    { command: "reflect", description: "[Admin] Chạy hậu kiểm rút kinh nghiệm & chấm điểm dự báo" },
    { command: "strategy", description: "[Admin] Xem & duyệt chiến lược phân tích (Champion/Challenger)" },
    { command: "brain", description: "Kho Tài sản Tri thức Tự Tiến Hóa (xem, duyệt Vault, xuất MD/SKILL)" },
    { command: "domain", description: "Quản lý Lĩnh vực Động (tạo/xem kho dữ liệu động tách biệt + báo cáo)" },
    { command: "diagnose", description: "[Admin] Chẩn đoán Nhân quả 6 tầng, Hộp đen, Luật tiên quyết & Replay" },
    { command: "sync", description: "[Admin] Đồng bộ lịch sử tin nhắn nhóm (/sync all | 48h | status)" },
    { command: "mediadl", description: "Tải media (reply file hoặc /mediadl all|photo|video|doc|voice)" },
    { command: "consolidate", description: "[Owner DM] Hợp nhất bộ nhớ & nhận báo cáo tuần ngay" },
    { command: "analyze", description: "[Admin] Phân tích phong cách thành viên & chưng cất tri thức" },
    { command: "exportdata", description: "[Admin] Xuất dataset nhóm (qa/kb/profiles/decisions/all)" },
    { command: "postvideo", description: "Đăng video vào nhóm (yêu cầu bot là Admin)" },
    { command: "postfile", description: "Đăng file vào nhóm (yêu cầu bot là Admin)" },
    { command: "groupmem", description: "Xem bộ nhớ dài hạn tự tóm tắt của nhóm" },
    { command: "status", description: "Kiểm tra trạng thái bot & quyền Admin" },
    { command: "rule", description: "[Admin] Rule chung / [Member] Rule riêng" },
    { command: "mem", description: "[Admin] Memory chung / [Member] Memory riêng" },
    { command: "summarize", description: "[Admin] Tóm tắt ngay tin nhắn nhóm vào bộ nhớ dài hạn" },
    { command: "ls", description: "[Admin] Liệt kê file trong folder sandbox" },
    { command: "read", description: "[Admin] Đọc file text trong sandbox" },
    { command: "write", description: "[Admin] Ghi file trong sandbox" },
  ]);

  console.log("========================================");
  console.log(`🤖 Bot Name     : ${config.botWakeName}`);
  const model = modelSettings.view();
  console.log(`🧠 AI           : ${model.active?.provider ?? "unavailable"} (${model.source})`);
  console.log(
    `🎨 Image Gen    : ${config.imageGenProvider}${
      config.imageGenProvider === "agy"
        ? " (Antigravity built-in image-generator)"
        : config.imageGenProvider === "agy-bridge"
          ? ` (Host Bridge -> ${config.agyBridgeUrl})`
          : config.imageGenProvider === "openai"
            ? ` (${config.openaiImageModel}, quality=${config.openaiImageQuality})`
            : " (flux, free)"
    }`,
  );
  console.log(`📁 Sandbox      : ${sandbox.rootDir}`);
  console.log(`🧠 Memory DB    : Hybrid JSONL + node:sqlite FTS5 + Auto-RAG + Social Graph + Decisions`);
  console.log(`🧬 Vector RAG   : ON (Local CPU ${localEmbedder.modelId}, Hybrid BM25+Cosine RRF)`);
  console.log(`🧠 Self-Reflect : ON (Closed-Loop L2 Experience Engine + Walk-Forward Backtest + Domain Playbooks)`);
  console.log(`🧬 Cognitive OS : ON (v15 Living Graph + Dual-Aspect RAG + Contradiction Gate + Safe Formula AST + Vault De-ID + /brain)`);
  console.log(`🌐 Domain OS    : ON (Dynamic Registry + Isolated Per-Domain SQLite + Pluggable Collectors + Reports RAG + /domain)`);
  console.log(`🔬 Causal Engine: ON (Execution Traces + 6-Stage Attribution + Double-Loop Patch + Pre-Flight Verifier + /diagnose)`);
  console.log(`🎙️ Voice STT    : ON (Local Whisper ${localTranscriber.modelId}, lazy + 10m idle dispose)`);
  console.log(`🪪 Face ID      : ON (${localFaceId.modelName}, global)`);
  const mlSnap = mlCoordinator.getSnapshot();
  console.log(`🧩 ML LRU Guard : ON (max ${mlSnap.maxLoadedModels} heavy models / ${mlSnap.maxRamMb} MB) | Disk GC: ON (7d outputs/uploads, 30d generated)`);
  console.log(`🛡️ Self-Heal    : ON (Heartbeat 30s + RSS 1400MB Guard + Daily SQLite VACUUM Backup 03:00 VN + Proxy Circuit Breaker)`);
  console.log(`🗞️ Consolidator : ON (Sunday 23:30 UTC+7 -> Owner DM Digest)`);
  const activeJobsCount = await jobScheduler.getTotalActiveJobs();
  console.log(`👂 Auto-Summary : ${config.autoSummaryEnabled ? `ON (every ${config.autoSummaryMinMessages} msgs or ${Math.round(config.autoSummaryIntervalMs / 60_000)}m)` : "OFF"}`);
  console.log(`⏰ Job Scheduler: ON (Asia/Ho_Chi_Minh UTC+7, ${activeJobsCount} active job(s))`);
  console.log(`😎 Expressions  : ON (auto-react cooldown ${Math.round(config.expressReactionCooldownMs / 1000)}s, packs: ${config.defaultStickerPacks.join(", ")})`);
  console.log(`👁️ MTProto Obs  : ${mtprotoObserver ? `ON (${config.botObserverMode}, watched: ${[...config.watchedBotUsernames].join(", ")})` : "OFF (set MTPROTO_ENABLED=true after `npm run auth:observer`)"}`);
  console.log(`👥 Allowed Grp  : ${config.allowedGroupIds.size === 0 ? "Any group" : [...config.allowedGroupIds].join(", ")}`);
  console.log(`⏸️ Disabled Grp : ${[...(config.disabledGroupIds ?? [])].join(", ") || "None"}`);
  console.log(`🔑 Owner DM     : ${config.ownerTelegramIds.size === 0 ? "Disabled (set OWNER_TELEGRAM_IDS to enable)" : [...config.ownerTelegramIds].join(", ")}`);
  console.log("========================================");

  const startBackgroundProfileCatchUp = (): void => {
    void (async () => {
      try {
        const backfilled = await memoryDb.backfillAllGroups();
        const totalImported = backfilled.reduce((acc, g) => acc + g.imported, 0);
        if (totalImported > 0) {
          console.log(`📥 Backfilled ${totalImported} historical message(s) across ${backfilled.length} group(s).`);
        }

        const rosterCache = new Map<number, Map<number, string>>();
        const summary = await memberProfiler.analyzeAllPendingGroups({
          minNewCount: 5,
          delayBetweenUsersMs: 1_500,
          resolveDisplayName: async (chatId, userId) => {
            let map = rosterCache.get(chatId);
            if (!map) {
              const members = await memberRoster.getMembers(chatId);
              map = new Map(
                members.map((m) => [m.userId, m.username ? `@${m.username}` : m.displayName]),
              );
              rosterCache.set(chatId, map);
            }
            return map.get(userId);
          },
        });
        console.log(
          `🧬 Startup member profiling catch-up done: ${summary.membersUpdated} member(s) updated, ${summary.knowledgeDistilled} KB item(s) distilled across ${summary.groupsScanned} group(s)${summary.errors > 0 ? ` (${summary.errors} error(s))` : ""}.`,
        );

        const embSummary = await backfillGroupEmbeddings(memoryDb, localEmbedder, {
          limitPerGroup: 150,
        });
        console.log(
          `🧲 Local Vector RAG ready (${localEmbedder.modelId}): embedded ${embSummary.itemsEmbedded} new item(s) across ${embSummary.groupsScanned} group(s).`,
        );

        // v13/v15/v17 Startup Cognitive Asset Catch-Up: seed Global Vault Action Playbooks + upgrade legacy KB + dual-aspect vectors
        const vaultSeed = await ensureDefaultActionPlaybooks(cognitiveStore, localEmbedder).catch(() => ({
          seeded: 0,
          embedded: 0,
        }));
        const knownGroups = await memoryDb.listKnownGroupIds();
        let cogMigrated = 0;
        let cogEmbedded = vaultSeed.embedded;
        let cogSnapshots = cognitiveStore.ensureBaselineSnapshots("vault");
        const vaultMissing = new Map<string, ReturnType<typeof cognitiveStore.listAssetsMissingEmbeddings>[number]>();
        for (const a of cognitiveStore.listAssetsMissingEmbeddings("vault", localEmbedder.modelId, 40)) {
          vaultMissing.set(a.id, a);
        }
        for (const a of cognitiveStore.listAssetsMissingDualAspectEmbeddings("vault", localEmbedder.modelId, 40)) {
          vaultMissing.set(a.id, a);
        }
        for (const a of vaultMissing.values()) {
          const ok = await cognitiveCompiler.embedAssetDualAspects("vault", a).catch(() => false);
          if (ok) cogEmbedded += 1;
        }
        for (const gid of knownGroups) {
          const mig = cognitiveStore.migrateLegacyKnowledgeItems(gid);
          cogMigrated += mig.migrated;
          cogSnapshots += cognitiveStore.ensureBaselineSnapshots(gid);
          const missingVecAssets = new Map<string, ReturnType<typeof cognitiveStore.listAssetsMissingEmbeddings>[number]>();
          for (const a of cognitiveStore.listAssetsMissingEmbeddings(gid, localEmbedder.modelId, 40)) {
            missingVecAssets.set(a.id, a);
          }
          for (const a of cognitiveStore.listAssetsMissingDualAspectEmbeddings(gid, localEmbedder.modelId, 40)) {
            missingVecAssets.set(a.id, a);
          }
          for (const a of missingVecAssets.values()) {
            const ok = await cognitiveCompiler.embedAssetDualAspects(gid, a).catch(() => false);
            if (ok) cogEmbedded += 1;
          }
        }
        if (vaultSeed.seeded > 0 || cogMigrated > 0 || cogEmbedded > 0 || cogSnapshots > 0) {
          console.log(
            `🧬 Cognitive OS catch-up: seeded ${vaultSeed.seeded} Vault playbook(s), migrated ${cogMigrated} legacy KB item(s), ${cogSnapshots} baseline snapshot(s), embedded ${cogEmbedded} dual-aspect asset(s) across ${knownGroups.length} group(s).`,
          );
        }

        // v14 Startup Dynamic Domain Vector Catch-Up (embeds domain manifests in registry.sqlite for 384d semantic routing)
        const missingDomainVecs = domainRegistry.listDomainsMissingEmbeddings(localEmbedder.modelId);
        let domainEmbedded = 0;
        for (const dm of missingDomainVecs) {
          if (dm.ownerChatId !== undefined && config.disabledGroupIds?.has(dm.ownerChatId)) continue;
          const text = `${dm.domainId} | ${dm.title} | ${dm.description} | ${dm.keywords.join(" ")}`;
          const vec = await localEmbedder.embed(text).catch(() => null);
          if (vec) {
            domainRegistry.saveDomainEmbedding(dm, localEmbedder.modelId, vec);
            domainEmbedded += 1;
          }
        }
        if (domainEmbedded > 0) {
          console.log(
            `🌐 Domain OS catch-up: embedded ${domainEmbedded} dynamic domain manifest(s) into registry.sqlite.`,
          );
        }
      } catch (err) {
        console.warn("⚠️ Startup member profiling catch-up warning:", err);
      }
    })();
  };

  // Pre-warm persistent ACP worker in background so even the first Telegram message is fast,
  // then run incremental member profiling catch-up on the isolated __utility__ lane.
  if (!aiProvider.hasOverride && (config.aiCliProvider === "agy" || config.aiCliProvider === "gemini")) {
    console.log(`🔥 Warming up persistent ${config.aiCliProvider.toUpperCase()} ACP worker...`);
    void aiProvider
      .warmup()
      .then(() => {
        console.log(`⚡ ${config.aiCliProvider.toUpperCase()} ACP worker is WARM and ready!`);
        startBackgroundProfileCatchUp();
      })
      .catch((err) => {
        console.warn(`⚠️ ${config.aiCliProvider.toUpperCase()} ACP warm-up warning (will auto-retry on first message):`, err);
        startBackgroundProfileCatchUp();
      });
  } else {
    startBackgroundProfileCatchUp();
  }

  if (mtprotoObserver) {
    void mtprotoObserver.start().catch((err) => {
      console.error("⚠️ MTProto Read-Only Observer startup failed (bot continues normally):", err);
    });
  }

  await bot.start({
    allowed_updates: ["message", "edited_message", "my_chat_member", "callback_query"],
    onStart: (botInfo) => {
      console.log(`✅ Bot @${botInfo.username} (${config.botWakeName}) is now running via long polling!`);
    },
  });
}

main().catch((err) => {
  console.error("❌ Fatal startup error:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
