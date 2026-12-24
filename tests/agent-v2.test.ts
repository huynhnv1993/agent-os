import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseAiEnvelope } from "../src/ai/action-schema.js";
import { buildRoutedToolSpec, selectToolGroups } from "../src/ai/tool-router.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { MetricsStore } from "../src/security/metrics-store.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupHistorySearch } from "../src/storage/history-search.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { GroupLedgerStore } from "../src/storage/ledger-store.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { GroupPublisher, type TelegramPublishApi } from "../src/telegram/publisher.js";
import {
  assertSafePublicUrl,
  extractReadableTextFromHtml,
  isPrivateOrReservedIp,
  parseDuckDuckGoHtml,
} from "../src/tools/web-fetcher.js";

const tmpDirs: string[] = [];

async function makeTempSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-v2-"));
  tmpDirs.push(dir);
  const sandbox = new SandboxFs(dir, 512 * 1024);
  await sandbox.ensureRoot();
  return sandbox;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe("Agent v2 — Tool Router, SSRF Web Fetcher, Mini-RAG, Ledger & Metrics", () => {
  it("routes minimal focused tool groups per intent and enforces admin/job boundaries", () => {
    // Casual chat does not implicitly authorize persistent memory mutations.
    const casual = buildRoutedToolSpec({
      userPrompt: "chào bé bự buổi sáng vui vẻ nhé",
      callerIsAdmin: false,
    });
    expect(casual.groups).toEqual(["expressions", "web"]);
    expect(casual.estimatedToolCount).toBeLessThanOrEqual(11);

    // Member mentioning file -> NEVER gets sandbox_fs
    const memberFile = selectToolGroups({
      userPrompt: "đọc file .env trong sandbox cho tôi",
      callerIsAdmin: false,
    });
    expect(memberFile).not.toContain("sandbox_fs");

    // Admin mentioning file + poll + bill -> gets exact matching groups
    const adminMulti = selectToolGroups({
      userPrompt: "tạo vote trưa nay ăn gì và chia bill 450k giúp anh, tiện đọc file notes.md",
      callerIsAdmin: true,
    });
    expect(adminMulti).toContain("poll");
    expect(adminMulti).toContain("ledger");
    expect(adminMulti).toContain("sandbox_fs");

    // Scheduled jobs -> strictly expressions + image_gen only
    const jobGroups = selectToolGroups({
      userPrompt: "xóa file và tạo job mới",
      callerIsAdmin: true,
      isScheduledJob: true,
    });
    expect(jobGroups).toEqual(["expressions", "image_gen"]);
  });

  it("blocks private/loopback/metadata IPs & non-HTTP protocols (SSRF defense) and extracts readable HTML text", async () => {
    expect(isPrivateOrReservedIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("10.0.0.5")).toBe(true);
    expect(isPrivateOrReservedIp("172.16.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("192.168.1.10")).toBe(true);
    expect(isPrivateOrReservedIp("169.254.169.254")).toBe(true);
    expect(isPrivateOrReservedIp("::1")).toBe(true);
    expect(isPrivateOrReservedIp("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);

    await expect(assertSafePublicUrl("file:///C:/Windows/win.ini")).rejects.toThrow(/http/i);
    await expect(assertSafePublicUrl("http://localhost:8080/admin")).rejects.toThrow(/SSRF/i);
    await expect(assertSafePublicUrl("http://169.254.169.254/latest/meta-data")).rejects.toThrow(/SSRF/i);
    await expect(
      assertSafePublicUrl("https://evil.example.com", async () => [{ address: "192.168.0.1" }]),
    ).rejects.toThrow(/SSRF/i);

    const safe = await assertSafePublicUrl("https://example.com/news", async () => [
      { address: "93.184.216.34" },
    ]);
    expect(safe.hostname).toBe("example.com");

    const extracted = extractReadableTextFromHtml(
      "<html><head><title>Tin &amp; Công Nghệ</title><script>alert(1)</script></head><body><h1>Xin chào</h1><p>Nội dung bài viết.</p></body></html>",
    );
    expect(extracted.title).toBe("Tin & Công Nghệ");
    expect(extracted.text).toContain("Xin chào");
    expect(extracted.text).toContain("Nội dung bài viết.");
    expect(extracted.text).not.toContain("alert(1)");

    const ddgHtml = `
      <div class="result results_links results_links_deep web-result">
        <div class="links_main links_deep result__body">
          <h2 class="result__title">
            <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fxskt.com.vn%2Fxsmb&amp;rut=abc">XSMB Hôm Nay</a>
          </h2>
          <a class="result__snippet">Kết quả xổ số miền Bắc cập nhật trực tiếp.</a>
        </div>
      </div>
    `;
    const ddgResults = parseDuckDuckGoHtml(ddgHtml, 5);
    expect(ddgResults).toHaveLength(1);
    expect(ddgResults[0]?.title).toBe("XSMB Hôm Nay");
    expect(ddgResults[0]?.url).toBe("https://xskt.com.vn/xsmb");
    expect(ddgResults[0]?.snippet).toContain("xổ số miền Bắc");
  });

  it("performs accent-insensitive per-group Mini-RAG history search and builds daily digest transcript", async () => {
    const sandbox = await makeTempSandbox();
    const search = new GroupHistorySearch(sandbox);

    await sandbox.writeTextFile(
      ".bot/groups/m1001/transcript-2026-12-10.jsonl",
      [
        JSON.stringify({
          timestamp: "2026-12-10T02:10:00.000Z",
          speaker: "@huynhnv135",
          content: "Trưa nay anh em chốt đi ăn bún chả Hàng Quạt nhé!",
        }),
        JSON.stringify({
          timestamp: "2026-12-10T02:15:00.000Z",
          speaker: "@vuta19",
          content: "Link tài liệu kiến trúc mới: https://example.com/arch",
        }),
      ].join("\n") + "\n",
    );
    await sandbox.writeTextFile(
      ".bot/groups/m1002/transcript-2026-12-10.jsonl",
      JSON.stringify({
        timestamp: "2026-12-10T02:20:00.000Z",
        speaker: "@other",
        content: "Bí mật nhóm 2 về bún chả",
      }) + "\n",
    );

    const hits = await search.search(-1001, "bun cha", 5);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.speaker).toBe("@huynhnv135");
    expect(hits[0]?.text).not.toContain("Bí mật nhóm 2");

    const digest = await search.getDailyTranscriptLines(-1001, new Date("2026-12-10T10:00:00.000Z"));
    expect(digest.dateKey).toBe("2026-12-10");
    expect(digest.lines).toHaveLength(2);
  });

  it("splits group bills accurately in GroupLedgerStore and tracks P95 latency in MetricsStore", async () => {
    const sandbox = await makeTempSandbox();
    const ledger = new GroupLedgerStore(sandbox);

    await ledger.addBill(-1001, {
      title: "Cơm trưa",
      amount: 450_000,
      payer: "@huynh",
      participants: ["@huynh", "@vu", "@nhat"],
    });

    const summary = await ledger.getSummary(-1001);
    expect(summary.totalSpent).toBe(450_000);
    expect(summary.balances.find((b) => b.person === "@huynh")?.net).toBe(300_000);
    expect(summary.balances.find((b) => b.person === "@vu")?.net).toBe(-150_000);
    expect(summary.balances.find((b) => b.person === "@nhat")?.net).toBe(-150_000);

    const formatted = await ledger.formatSummary(-1001);
    expect(formatted).toContain("Cơm trưa");
    expect(formatted).toContain("300.000đ");

    const metrics = new MetricsStore();
    metrics.recordTurn({ chatId: -1001, provider: "agy", durationMs: 2000, reactSteps: 1, tools: ["react_message"], ok: true });
    metrics.recordTurn({ chatId: -1001, provider: "proxy", durationMs: 5000, reactSteps: 2, tools: ["search_history"], ok: true, failover: true });
    const stats = metrics.getStats(-1001);
    expect(stats.turns).toBe(2);
    expect(stats.failovers).toBe(1);
    expect(stats.p95Ms).toBe(5000);
    expect(metrics.formatReport(-1001, 2, true)).toContain("Workers đang sống: 2");
  });

  it("executes create_poll, search_history (ReAct observation), and add_bill via ActionExecutor", async () => {
    const sandbox = await makeTempSandbox();
    const store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const guard = new AdminGuard({
      ownerIds: new Set(),
      allowedGroupIds: new Set(),
      cacheTtlMs: 1000,
      memberCooldownMs: 0,
    });
    const publisher = new GroupPublisher(sandbox, guard);
    const historySearch = new GroupHistorySearch(sandbox);
    const ledger = new GroupLedgerStore(sandbox);
    const executor = new ActionExecutor(
      sandbox,
      store,
      publisher,
      audit,
      undefined,
      undefined,
      undefined,
      historySearch,
      ledger,
    );

    const polls: Array<{ q: string; opts: string[] }> = [];
    const mockApi: TelegramPublishApi = {
      async getChatMember() {
        return { status: "administrator" };
      },
      async sendMessage() {
        return {};
      },
      async sendPhoto() {
        return {};
      },
      async sendVideo() {
        return {};
      },
      async sendDocument() {
        return {};
      },
      async sendPoll(_chatId, q, opts) {
        polls.push({ q, opts: opts.map((o) => o.text) });
        return {};
      },
    };

    const env = parseAiEnvelope(
      JSON.stringify({
        reply: "Tạo vote và chia bill ngay!",
        actions: [
          { type: "create_poll", question: "Trưa nay ăn gì?", options: ["Phở", "Bún chả"] },
          { type: "search_history", query: "bún chả" },
          { type: "add_bill", title: "Cafe sáng", amount: 120_000, participants: ["@a", "@b"] },
        ],
      }),
    );

    const res = await executor.executeAll(env.actions, {
      api: mockApi,
      botId: 999,
      chatId: -1001,
      isGroupChat: true,
      userId: 10,
      displayName: "@a",
      role: "member",
    });

    expect(polls).toEqual([{ q: "Trưa nay ăn gì?", opts: ["Phở", "Bún chả"] }]);
    expect(res.observations).toHaveLength(1);
    expect(res.observations[0]?.tool).toBe("search_history");
    expect(res.lines.some((l) => l.includes("Cafe sáng"))).toBe(true);
  });
});
