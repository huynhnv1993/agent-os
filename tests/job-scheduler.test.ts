import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseAiEnvelope } from "../src/ai/action-schema.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import {
  getLocalTimeParts,
  JobScheduler,
  normalizeScheduleTime,
} from "../src/storage/job-scheduler.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { GroupPublisher, type TelegramPublishApi } from "../src/telegram/publisher.js";

const tmpDirs: string[] = [];

async function makeTempSandbox(): Promise<SandboxFs> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-jobs-"));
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

describe("JobScheduler & MemberRosterStore", () => {
  it("normalizes schedule time and converts UTC timestamps accurately to Asia/Ho_Chi_Minh (UTC+7)", () => {
    expect(normalizeScheduleTime("8h15")).toBe("08:15");
    expect(normalizeScheduleTime("08:15")).toBe("08:15");
    expect(() => normalizeScheduleTime("25:99")).toThrow();

    // 2026-12-10T01:15:00Z === 2026-12-10 08:15 Asia/Ho_Chi_Minh (Thursday = 4)
    const vn = getLocalTimeParts(new Date("2026-12-10T01:15:00.000Z"), "Asia/Ho_Chi_Minh");
    expect(vn.dateKey).toBe("2026-12-10");
    expect(vn.timeKey).toBe("08:15");
    expect(vn.runKey).toBe("2026-12-10T08:15");
    expect(vn.dayOfWeek).toBe(4);
  });

  it("fires daily/weekdays/once jobs on exact UTC+7 time and prevents duplicate firing across ticks & restarts", async () => {
    const sandbox = await makeTempSandbox();
    const scheduler = new JobScheduler(sandbox, { timeZone: "Asia/Ho_Chi_Minh" });
    const fired: string[] = [];
    scheduler.setExecutor(async (job) => {
      fired.push(`${job.chatId}:${job.id}`);
    });

    const jDaily = await scheduler.createJob({
      chatId: -1001,
      time: "08:15",
      repeat: "daily",
      mode: "ai",
      prompt: "Chúc buổi sáng từng người trong nhóm",
      createdBy: "@huynhnv135",
    });

    const jWeekdays = await scheduler.createJob({
      chatId: -1001,
      time: "08:15",
      repeat: "weekdays",
      mode: "text",
      prompt: "Standup thôi!",
      createdBy: "@huynhnv135",
    });

    const jOnce = await scheduler.createJob(
      {
        chatId: -1002,
        time: "08:15",
        repeat: "once",
        runDate: "2026-12-10",
        mode: "text",
        prompt: "Nhắc 1 lần",
        createdBy: "@huynhnv135",
      },
      new Date("2026-12-10T00:00:00.000Z"),
    );

    // Thursday 2026-12-10 08:15 VN -> all 3 fire once
    const thuMorning = new Date("2026-12-10T01:15:10.000Z");
    const count1 = await scheduler.tick(thuMorning);
    expect(count1).toBe(3);

    // Second tick in the SAME minute -> 0 fired (anti-double-fire)
    const count2 = await scheduler.tick(new Date("2026-12-10T01:15:40.000Z"));
    expect(count2).toBe(0);

    // Simulated bot restart in the same minute -> still 0 fired because lastRunKey persisted
    const reloaded = new JobScheduler(sandbox, { timeZone: "Asia/Ho_Chi_Minh" });
    reloaded.setExecutor(async (job) => {
      fired.push(`reloaded:${job.id}`);
    });
    expect(await reloaded.tick(new Date("2026-12-10T01:15:50.000Z"))).toBe(0);

    // Once job must now be auto-disabled
    const group2Jobs = await reloaded.listJobs(-1002);
    expect(group2Jobs.find((j) => j.id === jOnce.id)?.enabled).toBe(false);

    // Saturday 2026-12-12 08:15 VN -> daily fires, weekdays does NOT fire
    const satMorning = new Date("2026-12-12T01:15:05.000Z");
    const satFired = await reloaded.tick(satMorning);
    expect(satFired).toBe(1);
    expect(fired).toContain(`-1001:${jDaily.id}`);
    expect(fired).toContain(`-1001:${jWeekdays.id}`);
    expect(fired).toContain(`reloaded:${jDaily.id}`);
    expect(fired).not.toContain(`reloaded:${jWeekdays.id}`);
  });

  it("isolates per-group human member rosters and ignores bot accounts during syncAdmins", async () => {
    const sandbox = await makeTempSandbox();
    const roster = new MemberRosterStore(sandbox);

    await roster.recordMember(-1001, { userId: 10, username: "huynhnv135", displayName: "Huỳnh" });
    await roster.syncAdmins(-1001, {
      async getChatAdministrators() {
        return [
          { user: { id: 20, username: "vuta19", first_name: "Vũ", last_name: "Tá", is_bot: false } },
          { user: { id: 99, username: "cuc_suc_local_bot", first_name: "Cục Súc", is_bot: true } },
        ];
      },
    });

    const summaryA = await roster.formatForPrompt(-1001);
    const summaryB = await roster.formatForPrompt(-1002);
    expect(summaryA).toContain("@huynhnv135");
    expect(summaryA).toContain("@vuta19");
    expect(summaryA).not.toContain("cuc_suc_local_bot");
    expect(summaryB).toBeUndefined();
  });

  it("parses create_job/delete_job AI actions and restricts them strictly to Admins", async () => {
    const envelope = parseAiEnvelope(
      JSON.stringify({
        reply: "Ok anh, đã lên lịch 08:15 mỗi sáng!",
        actions: [
          {
            type: "create_job",
            time: "08:15",
            repeat: "daily",
            mode: "ai",
            prompt: "Chúc buổi sáng lần lượt từng người trong nhóm",
          },
        ],
      }),
    );
    expect(envelope.actions).toHaveLength(1);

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
    const scheduler = new JobScheduler(sandbox);
    const executor = new ActionExecutor(sandbox, store, publisher, audit, undefined, undefined, scheduler);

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
    };

    // Regular member -> denied
    const memberRes = await executor.executeAll(envelope.actions, {
      api: mockApi,
      botId: 999,
      chatId: -1005,
      isGroupChat: true,
      userId: 50,
      displayName: "@member",
      role: "member",
    });
    expect(memberRes.lines[0]).toContain("chỉ dành cho Admin");
    expect(await scheduler.listJobs(-1005)).toHaveLength(0);

    // Admin -> allowed and persisted
    const adminRes = await executor.executeAll(envelope.actions, {
      api: mockApi,
      botId: 999,
      chatId: -1005,
      isGroupChat: true,
      userId: 10,
      displayName: "@huynhnv135",
      role: "admin",
    });
    expect(adminRes.lines[0]).toContain("Đã tạo job");
    const saved = await scheduler.listJobs(-1005);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.time).toBe("08:15");
  });
});
