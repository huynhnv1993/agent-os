import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { GroupPublisher, type TelegramPublishApi } from "../src/telegram/publisher.js";

describe("ActionExecutor RBAC", () => {
  let tmpDir: string;
  let sandbox: SandboxFs;
  let store: KnowledgeStore;
  let executor: ActionExecutor;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-exec-"));
    sandbox = new SandboxFs(tmpDir);
    store = new KnowledgeStore(sandbox);
    await store.init();
    const audit = new AuditLogger(sandbox);
    const adminGuard = new AdminGuard({
      ownerIds: new Set([1]),
      allowedGroupIds: new Set(),
      cacheTtlMs: 30_000,
      memberCooldownMs: 0,
    });
    const publisher = new GroupPublisher(sandbox, adminGuard);
    executor = new ActionExecutor(sandbox, store, publisher, audit);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("allows member to save personal rule/memory & post media, while blocking admin-only actions", async () => {
    const api: TelegramPublishApi = {
      getChatMember: vi.fn(async () => ({ status: "administrator" })),
      sendMessage: vi.fn(async () => ({})),
      sendPhoto: vi.fn(async () => ({})),
      sendVideo: vi.fn(async () => ({})),
      sendDocument: vi.fn(async () => ({})),
    };

    const res = await executor.executeAll(
      [
        { type: "add_my_rule", content: "Xưng hô anh em với mình" },
        { type: "add_my_memory", content: "Mình đang học Rust" },
        { type: "set_bot_alias", alias: "Bé Na" },
        { type: "post_link", url: "https://rust-lang.org", caption: "Tài liệu Rust" },
        { type: "write_file", path: "hacked.txt", content: "nope" },
        { type: "add_rule", content: "Rule phá nhóm" },
        { type: "set_group_alias", alias: "Biệt danh phá" },
      ],
      {
        api,
        botId: 777,
        chatId: -1001,
        isGroupChat: true,
        userId: 505,
        username: "memberA",
        displayName: "@memberA",
        role: "member",
      },
    );

    expect(res.lines.some((l) => l.includes("rule riêng"))).toBe(true);
    expect(res.lines.some((l) => l.includes("bộ nhớ riêng"))).toBe(true);
    expect(res.lines.some((l) => l.includes("Đã đăng link"))).toBe(true);
    expect(res.lines.filter((l) => l.includes("chỉ dành cho Admin"))).toHaveLength(3);

    expect(await store.getMemberRules(505)).toContain("Xưng hô anh em");
    expect(await store.getMemberMemory(505)).toContain("học Rust");
    expect(await store.getMemberAliases(505)).toEqual(["Bé Na"]);
    expect(await store.getGroupAliases(-1001)).toEqual([]);
    expect(await sandbox.exists("hacked.txt")).toBe(false);
    expect(await store.getRules()).not.toContain("Rule phá nhóm");
  });

  it("allows admin to set shared group alias via set_group_alias", async () => {
    const api: TelegramPublishApi = {
      getChatMember: vi.fn(async () => ({ status: "administrator" })),
      sendMessage: vi.fn(async () => ({})),
      sendPhoto: vi.fn(async () => ({})),
      sendVideo: vi.fn(async () => ({})),
      sendDocument: vi.fn(async () => ({})),
    };

    const res = await executor.executeAll(
      [{ type: "set_group_alias", alias: "Bé Bự" }],
      {
        api,
        botId: 777,
        chatId: -1001,
        isGroupChat: true,
        userId: 1,
        username: "adminA",
        displayName: "@adminA",
        role: "admin",
      },
    );

    expect(res.lines.some((l) => l.includes("CHUNG") && l.includes("Bé Bự"))).toBe(true);
    expect(await store.getGroupAliases(-1001)).toEqual(["Bé Bự"]);
  });
});
