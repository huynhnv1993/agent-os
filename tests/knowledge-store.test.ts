import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { computeMuteUntilMs, KnowledgeStore } from "../src/storage/knowledge-store.js";

describe("KnowledgeStore", () => {
  let tmpDir: string;
  let sandbox: SandboxFs;
  let store: KnowledgeStore;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-store-"));
    sandbox = new SandboxFs(tmpDir);
    store = new KnowledgeStore(sandbox);
    await store.init();
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("initializes default RULES.md with Cục Súc persona and supports CRUD", async () => {
    const initial = await store.getRules();
    expect(initial).toContain("Cục Súc");

    await store.addRule("Luôn trả lời dưới 3 câu", "@admin");
    const afterAdd = await store.getRules();
    expect(afterAdd).toContain("Luôn trả lời dưới 3 câu");
    expect(afterAdd).toContain("@admin");

    await store.clearRules();
    const afterClear = await store.getRules();
    expect(afterClear).not.toContain("Luôn trả lời dưới 3 câu");
  });

  it("appends, searches, and resets global MEMORY.md", async () => {
    await store.addMemory("Deadline sprint 12 là thứ 6", "@lead");
    await store.addMemory("Server staging chạy ở port 8080", "@lead");

    const found = await store.searchMemory("staging");
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("8080");

    await store.clearMemory();
    expect(await store.searchMemory("staging")).toHaveLength(0);
  });

  it("isolates per-member personal RULES.md and MEMORY.md by userId", async () => {
    await store.addMemberRule(101, "Gọi mình là sếp Minh", "@minh");
    await store.addMemberMemory(101, "Mình thích uống cà phê sữa đá", "@minh");

    await store.addMemberRule(202, "Chỉ trả lời bằng tiếng Anh", "@lan");
    await store.addMemberMemory(202, "Đang làm module thanh toán", "@lan");

    const minhRules = await store.getMemberRules(101);
    const lanRules = await store.getMemberRules(202);
    expect(minhRules).toContain("sếp Minh");
    expect(minhRules).not.toContain("tiếng Anh");
    expect(lanRules).toContain("tiếng Anh");
    expect(lanRules).not.toContain("sếp Minh");

    expect(await store.searchMemberMemory(101, "cà phê")).toHaveLength(1);
    expect(await store.searchMemberMemory(202, "cà phê")).toHaveLength(0);
  });

  it("stores isolated per-member bot aliases in PROFILE.json", async () => {
    await store.addMemberAlias(101, "Bé Na", "@minh");
    await store.addMemberAlias(202, "Trợ lý Tí", "@lan");

    expect(await store.getMemberAliases(101)).toEqual(["Bé Na"]);
    expect(await store.getMemberAliases(202)).toEqual(["Trợ lý Tí"]);

    await expect(store.addMemberAlias(101, "a")).rejects.toThrow();
    await store.clearMemberAliases(101);
    expect(await store.getMemberAliases(101)).toEqual([]);
  });

  it("stores group-wide shared bot aliases per chatId", async () => {
    await store.addGroupAlias(-100555, "Bé Bự", "@huynhnv135");
    await store.addGroupAlias(-100555, "Đại Ca Bot", "@huynhnv135");
    await store.addGroupAlias(-100666, "Trợ Lý X", "@other");

    expect(await store.getGroupAliases(-100555)).toEqual(["Bé Bự", "Đại Ca Bot"]);
    expect(await store.getGroupAliases(-100666)).toEqual(["Trợ Lý X"]);

    await store.clearGroupAliases(-100555);
    expect(await store.getGroupAliases(-100555)).toEqual([]);
  });

  it("persists per-group ambient toggle independently without losing group aliases", async () => {
    await store.addGroupAlias(-100555, "Bé Bự", "@huynhnv135");
    expect(await store.isGroupAmbientEnabled(-100555)).toBe(false);

    await store.setGroupAmbientEnabled(-100555, true, "@huynhnv135");
    expect(await store.isGroupAmbientEnabled(-100555)).toBe(true);
    expect(await store.getGroupAliases(-100555)).toEqual(["Bé Bự"]);

    await store.setGroupAmbientEnabled(-100555, false, "@huynhnv135");
    expect(await store.isGroupAmbientEnabled(-100555)).toBe(false);
  });

  it("appends and archives compacted group long-term memory", async () => {
    await store.appendGroupLongTermSummary(-100123, "- Nhóm chốt họp thứ 2 lúc 9h");
    const before = await store.getGroupLongTermMemory(-100123);
    expect(before).toContain("chốt họp thứ 2");

    await store.replaceGroupLongTermMemoryWithArchive(-100123, "## Tổng hợp\n- Họp thứ 2 9h");
    const after = await store.getGroupLongTermMemory(-100123);
    expect(after).toContain("Đã tối ưu");
    expect(after).toContain("Họp thứ 2 9h");

    const groupEntries = await sandbox.listDir(".bot/groups/m100123", { includeHidden: true });
    expect(groupEntries.some((e) => e.name.startsWith("archive-"))).toBe(true);
  });

  it("isolates per-group RULES.md (cloned from global template) and per-group MEMORY.md without cross-group leakage", async () => {
    await store.addRule("Quy tắc nền Global chung", "@owner");
    await store.addMemory("Ghi chú DM riêng của Owner", "@owner");

    // Group A clones Global RULES.md on first access and starts with clean empty MEMORY.md
    const rulesA = await store.getGroupRules(-100111);
    expect(rulesA).toContain("Quy tắc nền Global chung");
    const memA = await store.getGroupMemory(-100111);
    expect(memA).not.toContain("Ghi chú DM riêng của Owner");

    // Add group-specific rule & memory to Group A
    await store.addGroupRule(-100111, "Nhóm A nhắc số lẻ thì đổi sang số chẵn", "@adminA");
    await store.addGroupMemory(-100111, "Anh Duy ở nhóm A là @dndvn9", "@adminA");

    // Group B must NOT see Group A's rule or memory!
    const rulesB = await store.getGroupRules(-100222);
    const memB = await store.getGroupMemory(-100222);
    expect(rulesB).toContain("Quy tắc nền Global chung");
    expect(rulesB).not.toContain("số lẻ");
    expect(memB).not.toContain("Anh Duy");

    // Global template must remain untouched by Group A's additions
    expect(await store.getRules()).not.toContain("số lẻ");

    // Clearing Group A rules re-clones cleanly from Global template
    await store.clearGroupRules(-100111);
    const resetRulesA = await store.getGroupRules(-100111);
    expect(resetRulesA).toContain("Quy tắc nền Global chung");
    expect(resetRulesA).not.toContain("số lẻ");
  });

  it("persists per-group mute state, auto-expires at UTC+7 deadline, and isolates groups", async () => {
    // 10:30 VN = 03:30 UTC
    const now = new Date("2026-12-10T03:30:00.000Z");
    const until12 = computeMuteUntilMs({ untilTimeVn: "12:00" }, now);
    expect(until12.mutedUntilMs).toBe(Date.parse("2026-12-10T05:00:00.000Z"));
    expect(until12.untilLabel).toContain("12:00 ngày 2026-12-10");

    await store.setGroupMute(-100111, {
      mutedUntilMs: until12.mutedUntilMs,
      untilLabel: until12.untilLabel,
      mutedBy: "@hungnq1108",
    });

    // Active before 12:00 VN in Group A, while Group B is NOT muted
    expect(await store.getGroupMuteState(-100111, Date.parse("2026-12-10T04:59:00.000Z"))).not.toBeNull();
    expect(await store.getGroupMuteState(-100222, Date.parse("2026-12-10T04:59:00.000Z"))).toBeNull();

    // Auto-expires cleanly at 12:00 VN
    expect(await store.getGroupMuteState(-100111, Date.parse("2026-12-10T05:00:00.000Z"))).toBeNull();

    // Indefinite mute stays active until explicit clearGroupMute
    const forever = computeMuteUntilMs({}, now);
    expect(forever.mutedUntilMs).toBeNull();
    await store.setGroupMute(-100111, {
      mutedUntilMs: forever.mutedUntilMs,
      untilLabel: forever.untilLabel,
      mutedBy: "@huynhnv135",
    });
    expect(await store.getGroupMuteState(-100111, Date.parse("2027-01-01T00:00:00.000Z"))).not.toBeNull();
    await store.clearGroupMute(-100111);
    expect(await store.getGroupMuteState(-100111)).toBeNull();
  });
});
