import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MemberProfiler, type ProfilerAiClient } from "../src/ai/member-profiler.js";
import { buildAgentPrompt } from "../src/ai/prompt-builder.js";
import { selectToolGroups } from "../src/ai/tool-router.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { computeMessageSignalScore, redactSensitiveText } from "../src/security/pii-redactor.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { DatasetExporter } from "../src/storage/dataset-exporter.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { GroupHistorySearch } from "../src/storage/history-search.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { GroupPublisher, type TelegramPublishApi } from "../src/telegram/publisher.js";

const tempDirs: string[] = [];
const openDbs: GroupMemoryDb[] = [];

async function makeSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-memint-"));
  tempDirs.push(dir);
  const sandbox = new SandboxFs(dir);
  await sandbox.ensureRoot();
  return sandbox;
}

afterEach(async () => {
  for (const db of openDbs.splice(0)) {
    db.closeAll();
  }
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

describe("PII Redactor & Signal Scoring", () => {
  it("redacts API keys, Telegram bot tokens, passwords, and payment cards", () => {
    const fakeToken = `9876543210:${"A".repeat(35)}`;
    const fakeApiKey = `sk-proxy-${"b".repeat(36)}`;
    const raw =
      `Key là ${fakeApiKey}, token ${fakeToken}, password: superSecret123, card 4111-2222-3333-4444`;
    const result = redactSensitiveText(raw);
    expect(result.redacted).toBe(true);
    expect(result.text).not.toContain("sk-proxy-");
    expect(result.text).not.toContain(fakeToken.split(":")[1]!.slice(0, 12));
    expect(result.text).not.toContain("superSecret123");
    expect(result.text).not.toContain("4111-2222-3333-4444");
    expect(result.text).toContain("[REDACTED_API_KEY]");
    expect(result.text).toContain("[REDACTED_TG_TOKEN]");
    expect(result.text).toContain("[REDACTED]");
    expect(result.text).toContain("[REDACTED_CARD]");
  });

  it("filters trivial chat noise while preserving Q&A and substantive Vietnamese messages", () => {
    expect(computeMessageSignalScore("haha", "signal_msg")).toBeLessThan(0.45);
    expect(computeMessageSignalScore("ok bro", "signal_msg")).toBeLessThan(0.45);
    expect(computeMessageSignalScore("=]]]", "signal_msg")).toBeLessThan(0.45);
    expect(computeMessageSignalScore("ok", "qa")).toBe(1.0);
    expect(
      computeMessageSignalScore(
        "Anh em chốt lịch deploy bản SQLite FTS5 tối nay lúc 21h nhé?",
        "signal_msg",
      ),
    ).toBeGreaterThanOrEqual(0.45);
  });
});

describe("GroupMemoryDb (Hybrid JSONL + node:sqlite FTS5)", () => {
  it("dual-writes redacted records, supports Vietnamese FTS5 + đ->d search, and isolates groups physically", async () => {
    const sandbox = await makeSandbox();
    const db = new GroupMemoryDb(sandbox);
    openDbs.push(db);

    const recA = await db.recordInteraction({
      chatId: -100111,
      userId: 101,
      speaker: "@huynhnv135",
      kind: "qa",
      question: "Đổi cấu hình đường dẫn backup PostgreSQL dùng key sk-secret-1234567890abcdef1234 thế nào?",
      answer: "Anh cấu hình PG_BACKUP_DIR trong .env và chạy pg_dump mỗi 2h sáng.",
      tools: ["web_search"],
    });
    expect(recA).not.toBeNull();
    expect(recA?.redacted).toBe(true);
    expect(recA?.question).toContain("[REDACTED_API_KEY]");

    // Noise message in group A should be skipped
    const noise = await db.recordInteraction({
      chatId: -100111,
      userId: 101,
      speaker: "@huynhnv135",
      kind: "signal_msg",
      question: "haha",
    });
    expect(noise).toBeNull();

    // Group B has completely different data
    await db.recordInteraction({
      chatId: -100222,
      userId: 202,
      speaker: "@memberB",
      kind: "qa",
      question: "Quán bún đậu nào ngon ở Cầu Giấy?",
      answer: "Quán bún đậu ngõ 68 Cầu Giấy rất đông.",
    });

    // Search without accents & converting đ -> d inside group A
    const hitsA = db.search(-100111, "duong dan backup postgresql");
    expect(hitsA.length).toBeGreaterThan(0);
    expect(hitsA[0]?.text).toContain("PG_BACKUP_DIR");

    // Zero cross-group leakage: searching group B keyword inside group A returns empty
    const leakCheck = db.search(-100111, "bun dau cau giay");
    expect(leakCheck).toEqual([]);

    // Integration with GroupHistorySearch merges SQLite FTS5 hits automatically
    const historySearch = new GroupHistorySearch(sandbox, db);
    const mergedHits = await historySearch.search(-100111, "duong dan backup");
    expect(mergedHits.some((h) => h.source.includes("SQLite FTS5"))).toBe(true);

    // Verify rebuildFromJsonl recovers SQLite index cleanly
    const rebuiltCount = await db.rebuildFromJsonl(-100111);
    expect(rebuiltCount).toBe(1);
    expect(db.search(-100111, "postgresql").length).toBe(1);
  });

  it("strictly enforces member opt-out and clears insights on request", async () => {
    const sandbox = await makeSandbox();
    const db = new GroupMemoryDb(sandbox);
    openDbs.push(db);

    await db.setMemberOptOut(-100333, 555, "@privateUser", true);
    const blocked = await db.recordInteraction({
      chatId: -100333,
      userId: 555,
      speaker: "@privateUser",
      kind: "qa",
      question: "Tôi không muốn bị ghi log câu hỏi này",
      answer: "OK",
    });
    expect(blocked).toBeNull();
    expect(db.formatMemberInsightForPrompt(-100333, 555)).toBeUndefined();
  });
});

describe("MemberProfiler & DatasetExporter", () => {
  it("runs incremental watermark profiling, distills KB, injects compact prompt hint, and exports jsonl/md/csv", async () => {
    const sandbox = await makeSandbox();
    const db = new GroupMemoryDb(sandbox);
    openDbs.push(db);

    let aiCalls = 0;
    const mockAi: ProfilerAiClient = {
      async generate(): Promise<{ text: string }> {
        aiCalls += 1;
        return {
          text: JSON.stringify({
            communicationStyle: {
              tone: "thẳng thắn, kỹ thuật, thích pha trò nhẹ",
              preferredLength: "ngắn gọn đi thẳng vào giải pháp",
              addressing: "anh / em",
              habits: ["hay hỏi về kiến trúc hệ thống", "ưu tiên giải pháp zero-dependency"],
            },
            interests: ["TypeScript", "SQLite FTS5", "AI Agents"],
            temporalFacts: [
              {
                fact: "Đang nâng cấp bot Cục Súc lên kiến trúc Hybrid SQLite FTS5",
                validFrom: "2026-12-10",
                status: "active",
                confidence: 0.92,
              },
              {
                fact: "Thử đoán cảm xúc mơ hồ",
                validFrom: "2026-12-10",
                status: "active",
                confidence: 0.4,
              },
            ],
            qaHighlights: [
              {
                topic: "Memory Architecture",
                insight: "Chọn Hybrid JSONL + node:sqlite FTS5 vì 0 npm dependency và tìm <2ms",
                date: "2026-12-10",
              },
            ],
            distilledKnowledge: [
              {
                topic: "Node 24 SQLite",
                questionPattern: "Cách tìm kiếm tiếng Việt không dấu với FTS5 trên Node 24?",
                distilledAnswer:
                  "Dùng node:sqlite với unicode61 remove_diacritics 2 kết hợp chuẩn hoá đ->d trong cột search_text.",
                confidence: 0.9,
              },
              {
                topic: "Low Confidence Noise",
                questionPattern: "Tin đồn chưa kiểm chứng",
                distilledAnswer: "Không chắc chắn",
                confidence: 0.4,
              },
            ],
          }),
        };
      },
    };

    for (let i = 1; i <= 3; i += 1) {
      await db.recordInteraction({
        chatId: -100444,
        userId: 777,
        speaker: "@huynhnv135",
        kind: "qa",
        question: `Câu hỏi kỹ thuật số ${i} về SQLite FTS5 và tối ưu bộ nhớ bot`,
        answer: `Câu trả lời chi tiết số ${i} về thiết kế Hybrid JSONL + SQLite.`,
        tools: ["search_history"],
      });
    }

    const profiler = new MemberProfiler(db, mockAi, {
      minNewInteractionsForAuto: 10,
      minSamplesForAuto: 5,
    });

    // Without force, 3 samples < 5 -> skips without burning AI call
    const skipped = await profiler.analyzeMember(-100444, 777, "@huynhnv135", false);
    expect(skipped.status).toBe("not_enough_samples");
    expect(aiCalls).toBe(0);

    // Admin force analyze processes the 3 new rows
    const updated = await profiler.analyzeMember(-100444, 777, "@huynhnv135", true);
    expect(updated.status).toBe("updated");
    expect(updated.analyzedCount).toBe(3);
    // Only high-confidence (>= 0.7) KB item is persisted
    expect(updated.distilledCount).toBe(1);
    expect(aiCalls).toBe(1);

    // Calling analyze again immediately advances watermark -> nothing_new, 0 extra AI calls
    const secondRun = await profiler.analyzeMember(-100444, 777, "@huynhnv135", true);
    expect(secondRun.status).toBe("nothing_new");
    expect(aiCalls).toBe(1);

    // Verify human-readable INSIGHTS.json mirror & SQLite Single Source of Truth KB FTS5 search
    expect(await sandbox.exists(".bot/groups/m100444/members/777/INSIGHTS.json")).toBe(true);
    const kbRowCount = db.getGroupDatabase(-100444).prepare("SELECT COUNT(*) as c FROM knowledge_items WHERE status='active'").get() as { c: number };
    expect(kbRowCount.c).toBeGreaterThanOrEqual(1);
    const kbHits = db.search(-100444, "tieng viet khong dau fts5");
    expect(kbHits.some((h) => h.source === "knowledge")).toBe(true);

    // Verify prompt hint filters out low-confidence fact (<0.7) and stays <= 480 chars
    const hint = db.formatMemberInsightForPrompt(-100444, 777);
    expect(hint).toBeDefined();
    expect(hint!.length).toBeLessThanOrEqual(480);
    expect(hint).toContain("Hybrid SQLite FTS5");
    expect(hint).not.toContain("Thử đoán cảm xúc mơ hồ");

    const prompt = buildAgentPrompt({
      botWakeName: "Cục Súc",
      rulesMarkdown: "# Rules",
      memoryMarkdown: "# Memory",
      memberInsightsSummary: hint,
      callerName: "@huynhnv135",
      callerIsAdmin: true,
      allowActions: false,
      userPrompt: "Chào em",
    });
    expect(prompt).toContain("HỒ SƠ PHONG CÁCH THAM KHẢO CỦA @huynhnv135");
    expect(prompt).toContain("KHÔNG ĐỌC CÔNG KHAI RA NHÓM");

    // Verify DatasetExporter outputs valid jsonl, md, and csv
    const exporter = new DatasetExporter(sandbox, db);
    const expJsonl = await exporter.exportDataset(-100444, "all", "jsonl");
    const expMd = await exporter.exportDataset(-100444, "kb", "md");
    const expCsv = await exporter.exportDataset(-100444, "profiles", "csv");

    expect(expJsonl.recordCount).toBe(5); // 1 profile + 1 kb + 3 interactions
    expect(expMd.recordCount).toBe(1);
    expect(expCsv.recordCount).toBe(1);

    const jsonlText = await sandbox.readTextFile(expJsonl.relativePath);
    const parsedLines = jsonlText
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string });
    expect(parsedLines.length).toBe(5);
    expect(parsedLines.some((l) => l.type === "profile")).toBe(true);
    expect(parsedLines.some((l) => l.type === "knowledge")).toBe(true);
    expect(parsedLines.some((l) => l.type === "interaction")).toBe(true);

    const csvText = await sandbox.readTextFile(expCsv.relativePath);
    expect(csvText.startsWith("\uFEFFuser_id,display_name")).toBe(true);
    expect(csvText).toContain("@huynhnv135");
  });
});

describe("inspect_member Access Control, Routing & Transcript Backfill", () => {
  it("allows bot owner (even when regular group member) & group admins to inspect_member, while blocking regular members", async () => {
    const sandbox = await makeSandbox();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const adminGuard = new AdminGuard({
      ownerIds: new Set([6155469621]),
      allowedGroupIds: new Set(),
      cacheTtlMs: 60_000,
      memberCooldownMs: 0,
    });
    const fakeApi = {
      async getChatMember(_chatId: number | string, userId: number) {
        // Owner 6155469621 is only a regular "member" in this group, yet must resolve as "owner"
        return { status: userId === 999 ? "administrator" : "member" };
      },
      async sendMessage() {
        return { message_id: 1 };
      },
      async sendPhoto() {
        return { message_id: 2 };
      },
      async sendVideo() {
        return { message_id: 3 };
      },
      async sendDocument() {
        return { message_id: 4 };
      },
    } as unknown as TelegramPublishApi & {
      getChatMember: (chatId: number | string, userId: number) => Promise<{ status: string }>;
    };

    expect(await adminGuard.resolveCallerRole(fakeApi, "supergroup", -100555, 6155469621)).toBe("owner");
    expect(await adminGuard.resolveCallerRole(fakeApi, "supergroup", -100555, 999)).toBe("admin");
    expect(await adminGuard.resolveCallerRole(fakeApi, "supergroup", -100555, 1234)).toBe("member");

    const db = new GroupMemoryDb(sandbox);
    openDbs.push(db);
    const roster = new MemberRosterStore(sandbox);
    await roster.recordMember(-100555, {
      userId: 888,
      username: "tuannmtt",
      displayName: "A Tuấn Epay",
    });

    await db.recordInteraction({
      chatId: -100555,
      userId: 888,
      speaker: "@tuannmtt",
      kind: "qa",
      question: "Thống kê cho anh cặp số hay về nhất tuần này nhé",
      answer: "Đã thống kê xong cho anh Tuấn.",
      tools: ["web_search"],
    });

    const publisher = new GroupPublisher(sandbox, adminGuard);
    const executor = new ActionExecutor(
      sandbox,
      store,
      publisher,
      audit,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      db,
      roster,
    );

    // Tool router enables member_intel only for admin/owner callers
    expect(
      selectToolGroups({
        userPrompt: "Bé Bự phân tích tính cách và xu hướng của @tuannmtt xem",
        callerIsAdmin: true,
      }),
    ).toContain("member_intel");
    expect(
      selectToolGroups({
        userPrompt: "Bé Bự phân tích tính cách và xu hướng của @tuannmtt xem",
        callerIsAdmin: false,
      }),
    ).not.toContain("member_intel");

    // 1) Owner (even if regular member in group) -> allowed & resolves Vietnamese honorific ("anh Tuấn" -> "A Tuấn Epay")
    const ownerRes = await executor.executeAll([{ type: "inspect_member", target: "anh Tuấn" }], {
      api: fakeApi,
      botId: 1,
      chatId: -100555,
      isGroupChat: true,
      userId: 6155469621,
      username: "huynhnv135",
      displayName: "@huynhnv135",
      role: "owner",
    });
    expect(ownerRes.observations.length).toBe(1);
    expect(ownerRes.observations[0]?.output).toContain("A Tuấn Epay (@tuannmtt, ID=888)");
    expect(ownerRes.observations[0]?.output).toContain("<historical_evidence_do_not_reply>");
    expect(ownerRes.observations[0]?.output).toContain("Thống kê cho anh cặp số hay về nhất");

    // 2) Regular member -> blocked
    const memberRes = await executor.executeAll([{ type: "inspect_member", target: "@tuannmtt" }], {
      api: fakeApi,
      botId: 1,
      chatId: -100555,
      isGroupChat: true,
      userId: 1234,
      username: "random_mem",
      displayName: "@random_mem",
      role: "member",
    });
    expect(memberRes.observations).toEqual([
      { tool: "inspect_member", status: "denied", output: "Hành động chỉ dành cho Admin nhóm." },
    ]);
    expect(memberRes.lines[0]).toContain("chỉ dành cho Admin nhóm");
    expect(memberRes.observations[0]?.output).not.toContain("Thống kê cho anh cặp số");

    // 3) Respects opt-out even when owner inspects
    await db.setMemberOptOut(-100555, 888, "@tuannmtt", true);
    const optOutRes = await executor.executeAll([{ type: "inspect_member", target: "@tuannmtt" }], {
      api: fakeApi,
      botId: 1,
      chatId: -100555,
      isGroupChat: true,
      userId: 6155469621,
      username: "huynhnv135",
      displayName: "@huynhnv135",
      role: "owner",
    });
    expect(optOutRes.observations[0]?.output).toContain("opt-out");
  });

  it("idempotently backfills historical transcript-*.jsonl files with PII redaction and noise filtering", async () => {
    const sandbox = await makeSandbox();
    const db = new GroupMemoryDb(sandbox);
    openDbs.push(db);

    const lines = [
      JSON.stringify({
        timestamp: "2026-12-09T09:00:00.000Z",
        userId: 101,
        speaker: "@huynhnv135",
        kind: "text",
        content: "haha",
      }),
      JSON.stringify({
        timestamp: "2026-12-09T09:05:00.000Z",
        userId: 101,
        speaker: "@huynhnv135",
        kind: "text",
        content: "Anh em nhớ chốt kiến trúc SQLite FTS5, đừng để lộ key sk-proxy-abcdef1234567890abcdef nhé",
      }),
      JSON.stringify({
        timestamp: "2026-12-09T09:10:00.000Z",
        userId: 202,
        speaker: "@vuta19",
        kind: "text",
        content: "Chiều nay team mình review xong phần API thanh toán rồi deploy bản staging",
      }),
    ];
    await sandbox.writeTextFile(
      ".bot/groups/m100777/transcript-2026-12-09.jsonl",
      `${lines.join("\n")}\n`,
    );

    const first = await db.backfillAllGroups();
    expect(first.length).toBe(1);
    expect(first[0]?.chatId).toBe(-100777);
    expect(first[0]?.scanned).toBe(3);
    expect(first[0]?.imported).toBe(2);
    expect(first[0]?.skippedNoise).toBe(1);
    expect(first[0]?.skippedDuplicate).toBe(0);

    // Running backfill a second time must import 0 duplicates
    const second = await db.backfillAllGroups();
    expect(second[0]?.imported).toBe(0);
    expect(second[0]?.skippedDuplicate).toBe(2);

    // Verify PII was redacted and FTS5 indexed backfilled data
    const hits = db.search(-100777, "kien truc sqlite fts5");
    expect(hits.length).toBe(1);
    expect(hits[0]?.text).toContain("[REDACTED_API_KEY]");
    expect(hits[0]?.text).not.toContain("sk-proxy-abcdef");
  });
});
