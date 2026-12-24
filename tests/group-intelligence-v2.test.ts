import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { GroupPulseAnalyzer } from "../src/ai/group-pulse-analyzer.js";
import { MemberProfiler } from "../src/ai/member-profiler.js";
import {
  isWeeklyConsolidationDue,
  MemoryConsolidator,
} from "../src/ai/memory-consolidator.js";
import { buildAgentPrompt } from "../src/ai/prompt-builder.js";
import { selectToolGroups } from "../src/ai/tool-router.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { EgressSanitizer } from "../src/security/egress-sanitizer.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { DatasetExporter } from "../src/storage/dataset-exporter.js";
import {
  GroupAnalyticsService,
  isRankingRestrictedForMembersByRules,
} from "../src/storage/group-analytics.js";
import {
  extractMentionedUsernames,
  GroupMemoryDb,
} from "../src/storage/group-memory-db.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { EngagementEngine } from "../src/telegram/engagement-engine.js";
import type { GroupPublisher, TelegramPublishApi } from "../src/telegram/publisher.js";

const tempDirs: string[] = [];

async function makeTempSandbox(): Promise<{
  dir: string;
  sandbox: SandboxFs;
  memoryDb: GroupMemoryDb;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-intel-v2-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir, 500_000);
  await sandbox.ensureRoot();
  const memoryDb = new GroupMemoryDb(sandbox);
  return { dir, sandbox, memoryDb };
}

afterEach(async () => {
  for (const d of tempDirs.splice(0, tempDirs.length)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("Group Intelligence v2 — Wave 1 (Auto-RAG & Social Graph Schema)", () => {
  it("extracts unique @mentions while excluding bot username", () => {
    const mentions = extractMentionedUsernames(
      "Ê @HungNQ1108 hỏi @tuannmtt và @cuc_suc_local_bot xem @hungnq1108 chốt chưa?",
      "cuc_suc_local_bot",
    );
    expect(mentions).toEqual(["hungnq1108", "tuannmtt"]);
  });

  it("migrates legacy SQLite DB without social columns idempotently", async () => {
    const { dir, memoryDb } = await makeTempSandbox();
    const chatId = -1001111;
    const legacyDir = path.join(dir, ".bot", "groups", "m1001111");
    await fs.mkdir(legacyDir, { recursive: true });

    // Create a legacy DB lacking reply_to_user_id and mentioned_users_json
    const legacyDb = new DatabaseSync(path.join(legacyDir, "memory.sqlite"));
    legacyDb.exec(`
      CREATE TABLE interactions (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        user_id INTEGER NOT NULL,
        speaker TEXT NOT NULL,
        kind TEXT NOT NULL,
        question TEXT NOT NULL,
        answer TEXT NOT NULL,
        tools_json TEXT NOT NULL,
        signal_score REAL NOT NULL,
        search_text TEXT NOT NULL,
        redacted INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
    `);
    legacyDb.close();

    // Recording an interaction via GroupMemoryDb should auto-migrate cleanly
    const saved = await memoryDb.recordInteraction({
      chatId,
      userId: 101,
      speaker: "@huynh",
      kind: "qa",
      question: "Chốt cấu hình nginx proxy cho server staging nhé @hung",
      answer: "Đã ghi nhận cấu hình nginx proxy.",
      replyToUserId: 202,
      mentionedUsers: ["hung"],
    });

    expect(saved?.replyToUserId).toBe(202);
    expect(saved?.mentionedUsers).toEqual(["hung"]);

    const events = memoryDb.listInteractionEventsForAnalytics(chatId);
    expect(events).toHaveLength(1);
    expect(events[0]?.replyToUserId).toBe(202);
    expect(events[0]?.mentionedUsers).toEqual(["hung"]);

    memoryDb.closeAll();
  });

  it("pre-fetches high-confidence group KB (<2ms) with strict group isolation and prompt priority", async () => {
    const { memoryDb } = await makeTempSandbox();
    const groupA = -1002001;
    const groupB = -1002002;

    await memoryDb.addKnowledgeItems(groupA, [
      {
        topic: "Deploy",
        questionPattern: "Cách restart dịch vụ staging bằng systemd",
        distilledAnswer: "Chạy lệnh systemctl restart epay-staging rồi xem journalctl -u epay-staging.",
        sourceUserId: 101,
        confidence: 0.9,
      },
      {
        topic: "LowConf",
        questionPattern: "Tin đồn quán phở gần công ty",
        distilledAnswer: "Hình như đóng cửa thứ 4.",
        sourceUserId: 101,
        confidence: 0.71, // Stored (>=0.7) but excluded from Auto-RAG (<0.75)
      },
    ]);

    const hitA = memoryDb.searchKnowledgeForPrompt(groupA, "hướng dẫn restart staging systemd giúp anh", 2);
    expect(hitA).toBeDefined();
    expect(hitA).toContain("epay-staging");

    const lowConfHit = memoryDb.searchKnowledgeForPrompt(groupA, "quán phở gần công ty", 2);
    expect(lowConfHit).toBeUndefined();

    // Group B must NEVER see Group A's knowledge
    const hitB = memoryDb.searchKnowledgeForPrompt(groupB, "restart staging systemd", 2);
    expect(hitB).toBeUndefined();

    // Verify prompt priority ordering: Security > Group RULES > Group MEMORY > Pre-fetched KB > Member INSIGHTS
    const prompt = buildAgentPrompt({
      botWakeName: "Cục Súc",
      rulesMarkdown: "- Rule nhóm A",
      memoryMarkdown: "- Memory nhóm A",
      knowledgeBaseContext: hitA,
      memberInsightsSummary: "Phong cách: ngắn gọn.",
      callerName: "@huynh",
      callerIsAdmin: true,
      allowActions: true,
      userPrompt: "Cách restart staging systemd?",
    });
    const idxSecurity = prompt.indexOf("QUY TẮC BẢO MẬT HỆ THỐNG");
    const idxRules = prompt.indexOf("RULES CỦA NHÓM");
    const idxMem = prompt.indexOf("MEMORY CỦA NHÓM");
    const idxKb = prompt.indexOf("HYBRID AUTO-RAG");
    const idxInsights = prompt.indexOf("HỒ SƠ PHONG CÁCH THAM KHẢO");

    expect(idxSecurity).toBeGreaterThan(-1);
    expect(idxSecurity).toBeLessThan(idxRules);
    expect(idxRules).toBeLessThan(idxMem);
    expect(idxMem).toBeLessThan(idxKb);
    expect(idxKb).toBeLessThan(idxInsights);

    memoryDb.closeAll();
  });
});

describe("Group Intelligence v2 — Wave 2 (Group Pulse & Social Graph)", () => {
  it("computes UTC+7 peak hours, social graph, and excludes opted-out members", async () => {
    const { sandbox, memoryDb } = await makeTempSandbox();
    const roster = new MemberRosterStore(sandbox);
    const analytics = new GroupAnalyticsService(memoryDb, roster);
    const chatId = -1003001;

    await roster.recordMember(chatId, { id: 1, first_name: "Huynh", username: "huynh" });
    await roster.recordMember(chatId, { id: 2, first_name: "Hung", username: "hung" });
    await roster.recordMember(chatId, { id: 3, first_name: "Secret", username: "secret_u" });
    await memoryDb.setMemberOptOut(chatId, 3, "@secret_u", true);

    const now = new Date("2026-12-10T08:00:00.000Z"); // 15:00 VN
    // 14:30 VN (07:30Z) messages
    await memoryDb.recordInteraction({
      chatId,
      userId: 1,
      speaker: "@huynh",
      kind: "qa",
      question: "Anh @hung check giúp em cấu hình server nhé",
      answer: "Ok đã check",
      replyToUserId: 2,
      mentionedUsers: ["hung"],
      createdAt: "2026-12-10T07:30:00.000Z",
    });
    await memoryDb.recordInteraction({
      chatId,
      userId: 2,
      speaker: "@hung",
      kind: "signal_msg",
      question: "Ok @huynh anh đã review xong cấu hình server rồi nhé",
      replyToUserId: 1,
      mentionedUsers: ["huynh"],
      createdAt: "2026-12-10T07:40:00.000Z",
    });
    // Opted-out user message (ignored by recordInteraction AND excluded from analytics)
    await memoryDb.recordInteraction({
      chatId,
      userId: 3,
      speaker: "@secret_u",
      kind: "qa",
      question: "Tin nhắn của người opt-out không được xuất hiện",
      answer: "ok",
      replyToUserId: 1,
      createdAt: "2026-12-10T07:45:00.000Z",
    });

    const report = await analytics.computeGroupAnalytics(chatId, { windowDays: 14, now });
    expect(report.totalEventsInWindow).toBe(2);
    expect(report.uniqueActiveMembers).toBe(2);
    expect(report.peakHours[0]?.hour).toBe(14); // 07:xx UTC = 14:xx VN
    expect(report.topPairs).toHaveLength(1);
    expect(report.topPairs[0]?.score).toBe(6); // 2 replies (*2=4) + 2 mentions (*1=2)
    expect(report.topContributors.some((c) => c.userId === 3)).toBe(false);

    memoryDb.closeAll();
  });

  it("synthesizes & caches GROUP_PULSE.json and restricts inspect_group to Admin/Owner", async () => {
    const { sandbox, memoryDb } = await makeTempSandbox();
    const roster = new MemberRosterStore(sandbox);
    const analytics = new GroupAnalyticsService(memoryDb, roster);
    const chatId = -1003002;

    for (let i = 0; i < 6; i += 1) {
      await memoryDb.recordInteraction({
        chatId,
        userId: 10 + (i % 2),
        speaker: i % 2 === 0 ? "@huynh" : "@tuan",
        kind: "qa",
        question: `Thảo luận triển khai AI agent bước ${i + 1} cho hệ thống nhóm`,
        answer: `Đã tổng hợp phương án bước ${i + 1}.`,
      });
    }

    let aiCalls = 0;
    const pulseAnalyzer = new GroupPulseAnalyzer(sandbox, memoryDb, analytics, {
      generate: async () => {
        aiCalls += 1;
        return {
          text: JSON.stringify({
            insideJokes: ["kèo cà phê token"],
            trendingTopics: [{ topic: "AI Agent", summary: "Bàn sâu về nâng cấp bot nhóm." }],
            moodThermometer: { label: "sôi nổi", note: "Anh em trao đổi đều và vui vẻ." },
            groupRoles: [{ member: "@huynh", role: "Kiến trúc sư", evidence: "Đề xuất nhiều tính năng AI." }],
          }),
        };
      },
    });

    const first = await pulseAnalyzer.analyzeGroupPulse(chatId, { force: false });
    expect(first.cached).toBe(false);
    expect(first.pulse?.moodThermometer.label).toBe("sôi nổi");
    expect(aiCalls).toBe(1);

    // Second call within 24h returns cached pulse without extra AI call
    const second = await pulseAnalyzer.analyzeGroupPulse(chatId, { force: false });
    expect(second.cached).toBe(true);
    expect(aiCalls).toBe(1);

    // Verify tool routing & RBAC on inspect_group
    expect(
      selectToolGroups({ userPrompt: "xem nhịp đập nhóm và social graph tuần này", callerIsAdmin: true }),
    ).toContain("group_intel");
    expect(
      selectToolGroups({ userPrompt: "xem nhịp đập nhóm và social graph tuần này", callerIsAdmin: false }),
    ).not.toContain("group_intel");

    const store = new KnowledgeStore(sandbox);
    await store.init();
    const executor = new ActionExecutor(
      sandbox,
      store,
      {} as GroupPublisher,
      new AuditLogger(sandbox),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      memoryDb,
      roster,
      pulseAnalyzer,
    );

    const memberRes = await executor.executeAll([{ type: "inspect_group", refresh: false }], {
      api: {} as TelegramPublishApi,
      botId: 999,
      chatId,
      isGroupChat: true,
      userId: 55,
      displayName: "@member",
      role: "member",
    });
    expect(memberRes.lines[0]).toContain("chỉ dành cho Admin");

    const adminRes = await executor.executeAll([{ type: "inspect_group", refresh: false }], {
      api: {} as TelegramPublishApi,
      botId: 999,
      chatId,
      isGroupChat: true,
      userId: 10,
      displayName: "@huynh",
      role: "owner",
    });
    expect(adminRes.observations[0]?.tool).toBe("inspect_group");
    expect(adminRes.observations[0]?.output).toContain("sôi nổi");

    memoryDb.closeAll();
  });
});

describe("Group Intelligence v2 — Wave 3 (Decisions Tracker & Piggyback Extraction)", () => {
  it("tracks decisions with dedup, redaction, prefix close, exporter support, and RBAC", async () => {
    const { sandbox, memoryDb } = await makeTempSandbox();
    const chatId = -1004001;

    // Piggyback extraction via MemberProfiler (0 extra LLM calls)
    for (let i = 0; i < 3; i += 1) {
      await memoryDb.recordInteraction({
        chatId,
        userId: 20,
        speaker: "@huynh",
        kind: "qa",
        question: `Anh em chốt tối thứ 6 đi ăn lẩu và deploy bản v2 trước 17h nhé (${i})`,
        answer: "Đã rõ sếp!",
      });
    }

    const profiler = new MemberProfiler(memoryDb, {
      generate: async () => ({
        text: JSON.stringify({
          communicationStyle: { tone: "thẳng thắn", preferredLength: "ngắn gọn", addressing: "anh/em", habits: [] },
          interests: ["AI"],
          behavioralProfile: { personalityTraits: [], desiresAndGoals: [], strengths: [], watchouts: [] },
          temporalFacts: [],
          qaHighlights: [],
          distilledKnowledge: [],
          extractedDecisions: [
            {
              kind: "event",
              summary: "Chốt đi ăn lẩu tối thứ 6 (kèm token ghp_123456789012345678901234567890123456)",
              ownerName: "@huynh",
              dueHint: "19:00 T6",
              confidence: 0.9,
            },
            {
              kind: "decision",
              summary: "Mục độ tin cậy thấp sẽ bị bỏ qua",
              confidence: 0.5,
            },
          ],
        }),
      }),
    });

    const profRes = await profiler.analyzeMember(chatId, 20, "@huynh", true);
    expect(profRes.status).toBe("updated");
    expect(profRes.decisionsExtracted).toBe(1);

    const open = memoryDb.listDecisions(chatId, { status: "open" });
    expect(open).toHaveLength(1);
    expect(open[0]?.summary).toContain("[REDACTED");
    expect(open[0]?.summary).not.toContain("ghp_1234567890");

    // Dedup check
    const dup = await memoryDb.addDecisions(chatId, [
      { summary: open[0]!.summary, ownerName: "@huynh", confidence: 1.0 },
    ]);
    expect(dup).toHaveLength(0);

    // Export includes decisions
    const exporter = new DatasetExporter(sandbox, memoryDb);
    const exp = await exporter.exportDataset(chatId, "decisions", "jsonl");
    expect(exp.recordCount).toBe(1);

    // RBAC check via ActionExecutor: member can read `list_decisions`, cannot `record_decision`/`close_decision`
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const executor = new ActionExecutor(
      sandbox,
      store,
      {} as GroupPublisher,
      new AuditLogger(sandbox),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      memoryDb,
    );

    const readByMember = await executor.executeAll([{ type: "list_decisions", status: "open" }], {
      api: {} as TelegramPublishApi,
      botId: 999,
      chatId,
      isGroupChat: true,
      userId: 77,
      displayName: "@mem",
      role: "member",
    });
    expect(readByMember.observations[0]?.output).toContain(open[0]!.id);

    const writeByMember = await executor.executeAll(
      [{ type: "record_decision", kind: "decision", summary: "Tự ý chốt" }],
      {
        api: {} as TelegramPublishApi,
        botId: 999,
        chatId,
        isGroupChat: true,
        userId: 77,
        displayName: "@mem",
        role: "member",
      },
    );
    expect(writeByMember.lines[0]).toContain("chỉ dành cho Admin");

    const closeByAdmin = await executor.executeAll(
      [{ type: "close_decision", decisionId: open[0]!.id, status: "done" }],
      {
        api: {} as TelegramPublishApi,
        botId: 999,
        chatId,
        isGroupChat: true,
        userId: 20,
        displayName: "@huynh",
        role: "admin",
      },
    );
    expect(closeByAdmin.lines[0]).toContain("hoàn thành");
    expect(memoryDb.listDecisions(chatId, { status: "open" })).toHaveLength(0);

    memoryDb.closeAll();
  });
});

describe("Group Intelligence v2 — Wave 4 (Weekly Consolidator & Owner DM Digest)", () => {
  it("fires strictly on Sunday >= 23:30 UTC+7 and prevents duplicate weekly runs across restarts", async () => {
    // 2026-12-13 is Sunday. 16:25 UTC = 23:25 VN (not yet due); 16:35 UTC = 23:35 VN (due!)
    const sun2325Vn = new Date("2026-12-13T16:25:00.000Z");
    const sun2335Vn = new Date("2026-12-13T16:35:00.000Z");
    const mon0900Vn = new Date("2026-12-14T02:00:00.000Z");

    expect(isWeeklyConsolidationDue(sun2325Vn, null)).toBe(false);
    expect(isWeeklyConsolidationDue(sun2335Vn, null)).toBe(true);
    expect(isWeeklyConsolidationDue(mon0900Vn, null)).toBe(false);

    const { dir, sandbox, memoryDb } = await makeTempSandbox();
    const roster = new MemberRosterStore(sandbox);
    const analytics = new GroupAnalyticsService(memoryDb, roster);
    const chatId = -1005001;

    // Seed duplicate KB + low-volume member (4 msgs) + duplicate temporal facts
    for (let i = 0; i < 4; i += 1) {
      await memoryDb.recordInteraction({
        chatId,
        userId: 30,
        speaker: "@an",
        kind: "qa",
        question: `Cấu hình backup postgres định kỳ cho nhóm (${i})`,
        answer: "Dùng pg_dump hàng ngày.",
        createdAt: "2026-12-12T08:00:00.000Z",
      });
    }
    await memoryDb.addKnowledgeItems(chatId, [
      {
        topic: "Postgres",
        questionPattern: "Cách backup postgres",
        distilledAnswer: "Chạy pg_dump vào lúc 02:00 sáng hàng ngày trên server.",
        sourceUserId: 30,
        confidence: 0.9,
      },
    ]);
    // Simulate a legacy pre-v10 duplicate KB row already sitting in SQLite so Weekly Consolidator deduplicates it
    memoryDb.getGroupDatabase(chatId).prepare(
      `INSERT INTO knowledge_items
       (id, topic, question_pattern, distilled_answer, keywords_json, source_user_id, confidence, valid_from, status, search_text, created_at)
       VALUES ('kb_legacy_dup', 'Postgres', 'Cách backup postgres', 'Chạy pg_dump vào lúc 02:00 sáng hàng ngày trên server.', '[]', 30, 0.8, '2026-12-10', 'active', 'postgres cach backup postgres chay pg_dump', '2026-12-10T00:00:00.000Z')`,
    ).run();

    const fakeAi = {
      generate: async (prompt: string) => {
        if (prompt.includes("Nhịp Đập Tập Thể")) {
          return {
            text: JSON.stringify({
              insideJokes: [],
              trendingTopics: [{ topic: "Postgres", summary: "Sao lưu DB định kỳ." }],
              moodThermometer: { label: "cân bằng", note: "Tập trung kỹ thuật." },
              groupRoles: [],
            }),
          };
        }
        return {
          text: JSON.stringify({
            communicationStyle: { tone: "gọn", preferredLength: "ngắn", addressing: "anh/em", habits: [] },
            interests: ["Postgres", "postgres"],
            behavioralProfile: { personalityTraits: [], desiresAndGoals: [], strengths: [], watchouts: [] },
            temporalFacts: [
              { fact: "Đang quản trị Postgres", validFrom: "2026-12-10", status: "active", confidence: 0.8 },
              { fact: "đang quản trị postgres", validFrom: "2026-12-12", status: "active", confidence: 0.9 },
            ],
            qaHighlights: [],
            distilledKnowledge: [],
            extractedDecisions: [
              { kind: "commitment", summary: "Thiết lập cronjob backup Postgres", ownerName: "@an", confidence: 0.85 },
            ],
          }),
        };
      },
    };

    const profiler = new MemberProfiler(memoryDb, fakeAi);
    const pulse = new GroupPulseAnalyzer(sandbox, memoryDb, analytics, fakeAi);
    const sanitizer = new EgressSanitizer({ secrets: ["sk-super-secret-123456"], sandboxRoot: dir });
    const metrics = new MetricsStore(sandbox, sanitizer);
    const deliveredDms: Array<{ ownerId: number; text: string }> = [];

    const consolidator1 = new MemoryConsolidator({
      sandbox,
      memoryDb,
      memberProfiler: profiler,
      groupPulseAnalyzer: pulse,
      memberRoster: roster,
      metricsStore: metrics,
      egressSanitizer: sanitizer,
      ownerIds: new Set([6155469621]),
      sendOwnerDm: async (ownerId, text) => {
        deliveredDms.push({ ownerId, text });
      },
      delayBetweenGroupsMs: 0,
      delayBetweenUsersMs: 0,
    });

    const run1 = await consolidator1.tick(sun2335Vn);
    expect(run1).not.toBeNull();
    expect(run1?.skipped).toBe(false);
    expect(run1?.groupsProcessed).toBe(1);
    expect(run1?.groupStats[0]?.membersUpdated).toBe(1);
    expect(run1?.groupStats[0]?.factsPruned).toBe(1);
    expect(run1?.groupStats[0]?.kbDeduplicated).toBe(1);
    expect(run1?.ownersNotified).toBe(1);
    expect(deliveredDms).toHaveLength(1);
    expect(deliveredDms[0]?.ownerId).toBe(6155469621);
    expect(deliveredDms[0]?.text).toContain("BÁO CÁO HỢP NHẤT BỘ NHỚ TUẦN");
    expect(deliveredDms[0]?.text).not.toContain(dir);

    // Fresh instance simulating bot restart in the same week -> MUST skip!
    const consolidator2 = new MemoryConsolidator({
      sandbox,
      memoryDb,
      memberProfiler: profiler,
      groupPulseAnalyzer: pulse,
      memberRoster: roster,
      metricsStore: metrics,
      egressSanitizer: sanitizer,
      ownerIds: new Set([6155469621]),
      sendOwnerDm: async (ownerId, text) => {
        deliveredDms.push({ ownerId, text });
      },
      delayBetweenGroupsMs: 0,
      delayBetweenUsersMs: 0,
    });

    const run2 = await consolidator2.tick(sun2335Vn);
    expect(run2).toBeNull();
    expect(deliveredDms).toHaveLength(1);

    memoryDb.closeAll();
  });
});

describe("Activity Ranking (Transcript UTC+7) + Rule-Gating + Tier-2 Tool Handoff", () => {
  it("counts full-day VN transcript across UTC boundary, allows members by default, and enforces RULES.md restriction", async () => {
    const { sandbox, memoryDb } = await makeTempSandbox();
    const roster = new MemberRosterStore(sandbox);
    const analytics = new GroupAnalyticsService(memoryDb, roster, sandbox);
    const store = new KnowledgeStore(sandbox);
    await store.init();

    const chatId = -1006001;
    await roster.recordMember(chatId, { id: 1, first_name: "Cong", username: "acongpham" });
    await roster.recordMember(chatId, { id: 2, first_name: "Huynh", username: "huynhnv135" });
    await roster.recordMember(chatId, { id: 3, first_name: "OptOut", username: "hidden" });
    await memoryDb.setMemberOptOut(chatId, 3, "@hidden", true);

    // 2026-12-09T23:30:00Z = 2026-12-10 06:30 VN (early morning TODAY VN, stored in Dec-09 UTC file!)
    const dec09 = [
      JSON.stringify({ timestamp: "2026-12-09T15:00:00.000Z", chatId, userId: 2, speaker: "@huynhnv135", kind: "text", content: "Tin hôm qua (22:00 VN Dec 9)" }),
      JSON.stringify({ timestamp: "2026-12-09T23:30:00.000Z", chatId, userId: 1, speaker: "@acongpham", kind: "text", content: "Chào buổi sáng 06:30 VN" }),
    ].join("\n") + "\n";
    // 2026-12-10T02:00:00Z = 2026-12-10 09:00 VN
    const dec10 = [
      JSON.stringify({ timestamp: "2026-12-10T02:00:00.000Z", chatId, userId: 1, speaker: "@acongpham", kind: "text", content: "Tin thứ 2 của Công" }),
      JSON.stringify({ timestamp: "2026-12-10T02:15:00.000Z", chatId, userId: 1, speaker: "@acongpham", kind: "photo", content: "Ảnh trưa" }),
      JSON.stringify({ timestamp: "2026-12-10T03:00:00.000Z", chatId, userId: 2, speaker: "@huynhnv135", kind: "text", content: "Tin của Huỳnh sáng nay" }),
      JSON.stringify({ timestamp: "2026-12-10T03:10:00.000Z", chatId, userId: 3, speaker: "@hidden", kind: "text", content: "Opt out user" }),
    ].join("\n") + "\n";

    await sandbox.writeTextFile(".bot/groups/m1006001/transcript-2026-12-09.jsonl", dec09);
    await sandbox.writeTextFile(".bot/groups/m1006001/transcript-2026-12-10.jsonl", dec10);

    const now = new Date("2026-12-10T04:45:00.000Z"); // 11:45 VN on 2026-12-10
    const report = await analytics.computeActivityRanking(chatId, { range: "today", now });
    expect(report.source).toBe("transcript");
    expect(report.totalMessages).toBe(4); // 3 from Cong (incl. 06:30 VN in Dec-09 UTC file!) + 1 from Huynh; excludes Dec-9 22:00 VN & OptOut
    expect(report.entries[0]?.label).toBe("@acongpham");
    expect(report.entries[0]?.messageCount).toBe(3);
    expect(report.entries[1]?.label).toBe("@huynhnv135");
    expect(report.entries[1]?.messageCount).toBe(1);

    // Member allowed by default via ActionExecutor
    const pulse = new GroupPulseAnalyzer(sandbox, memoryDb, analytics, { generate: async () => ({ text: "{}" }) });
    const executor = new ActionExecutor(
      sandbox,
      store,
      {} as GroupPublisher,
      new AuditLogger(sandbox),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      memoryDb,
      roster,
      pulse,
    );

    const memberAllowed = await executor.executeAll([{ type: "group_activity_ranking", range: "today" }], {
      api: {} as TelegramPublishApi,
      botId: 999,
      chatId,
      isGroupChat: true,
      userId: 1,
      displayName: "@acongpham",
      role: "member",
    });
    expect(memberAllowed.observations[0]?.tool).toBe("group_activity_ranking");
    expect(memberAllowed.observations[0]?.output).not.toContain("⛔");

    // Once Admin adds a restriction rule in RULES.md, Member is blocked while Admin still passes
    await store.addGroupRule(chatId, "Chỉ Admin mới được xem bảng xếp hạng thống kê tương tác của nhóm", "@huynhnv135");
    expect(isRankingRestrictedForMembersByRules(await store.getGroupRules(chatId))).toBe(true);

    const memberBlocked = await executor.executeAll([{ type: "group_activity_ranking", range: "today" }], {
      api: {} as TelegramPublishApi,
      botId: 999,
      chatId,
      isGroupChat: true,
      userId: 1,
      displayName: "@acongpham",
      role: "member",
    });
    expect(memberBlocked.observations[0]?.output).toContain("⛔");

    const adminStillAllowed = await executor.executeAll([{ type: "group_activity_ranking", range: "today" }], {
      api: {} as TelegramPublishApi,
      botId: 999,
      chatId,
      isGroupChat: true,
      userId: 2,
      displayName: "@huynhnv135",
      role: "owner",
    });
    expect(adminStillAllowed.observations[0]?.output).not.toContain("⛔");

    memoryDb.closeAll();
  });

  it("hands off tool/ranking task from Tier-2 to full agent when bot was just chatting, else stays SILENT", async () => {
    const engine = new EngagementEngine(
      { generate: async () => ({ text: '{"score":9,"action":"CHIME_IN","reply":"should not run"}' }) },
      { jitterMinMs: 0, jitterMaxMs: 0, minTier2CooldownMs: 0 },
    );

    const baseNow = 1_700_000_000_000;
    // Bot has NOT spoken recently -> Tier 2 must stay SILENT on tool task requests
    for (let i = 0; i < 4; i += 1) engine.recordHumanMessage(-1007001);
    const idleRes = await engine.evaluateTier2({
      chatId: -1007001,
      mode: "social",
      botWakeName: "Cục Súc",
      speakerName: "@acongpham",
      text: "hãy tổng hợp xem từ sáng tới giờ ai tương tác nhiều nhất, xếp hạng danh sách kèm số lượng",
      recentTurns: [],
      nowMs: baseNow,
    });
    expect(idleRes.action).toBe("SILENT");

    // Bot WAS just chatting 20s ago -> Tier 2 returns HANDOFF to full handleAiQuery with tools
    engine.recordBotReply(-1007001, "Trưa ăn nhẹ thôi anh nhé!", 1, false, baseNow);
    for (let i = 0; i < 3; i += 1) engine.recordHumanMessage(-1007001);
    const activeRes = await engine.evaluateTier2({
      chatId: -1007001,
      mode: "social",
      limitPer30MinOverride: "unlimited",
      botWakeName: "Cục Súc",
      speakerName: "@acongpham",
      text: "hãy tổng hợp xem từ sáng tới giờ ai tương tác nhiều nhất, xếp hạng danh sách kèm số lượng",
      recentTurns: [],
      nowMs: baseNow + 20_000,
    });
    expect(activeRes.action).toBe("HANDOFF");
  });
});
