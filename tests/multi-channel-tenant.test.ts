import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChannelRegistry, type ChannelAdapter, type InboundMessage, type OutboundAction } from "../src/core/channel-adapter.js";
import {
  discoverChannels,
  formatCompositeMemberId,
  resolveTenantPaths,
} from "../src/core/tenant-paths.js";
import {
  deleteChannelAccount,
  listChannelAccounts,
  toggleChannelAccount,
  upsertChannelAccount,
} from "../src/admin/channel-accounts.js";
import { buildTenantMigrationPlan } from "../src/scripts/migrate-tenants.js";

const tmpDirs: string[] = [];

function makeTempSandbox(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-tenant-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Multi-Channel Tenant Isolation", () => {
  it("isolates storage paths strictly across platforms and accounts", () => {
    const sandbox = makeTempSandbox();
    const tgA = resolveTenantPaths({ platform: "telegram", accountId: "bot_111" }, sandbox, { preferLegacy: false });
    const tgB = resolveTenantPaths({ platform: "telegram", accountId: "bot_222" }, sandbox, { preferLegacy: false });
    const discordA = resolveTenantPaths({ platform: "discord", accountId: "guild_999" }, sandbox, { preferLegacy: false });

    expect(tgA.groupDir(-100123)).not.toBe(tgB.groupDir(-100123));
    expect(tgA.memberDir(42)).not.toBe(tgB.memberDir(42));
    expect(tgA.memberDir(42)).not.toBe(discordA.memberDir(42));
    expect(formatCompositeMemberId({ platform: "telegram", accountId: "bot_111" }, 42)).toBe("telegram:42");
    expect(formatCompositeMemberId({ platform: "discord", accountId: "guild_999" }, 42)).toBe("discord:42");
    expect(tgA.sharedDir).toBe(discordA.sharedDir);
  });

  it("falls back to legacy Telegram paths until migrated and discovers channels accurately", () => {
    const sandbox = makeTempSandbox();
    const legacyGroup = path.join(sandbox, ".bot", "groups", "m100555");
    const legacyArchive = path.join(sandbox, ".bot", "account-archive", "61550001");
    fs.mkdirSync(legacyGroup, { recursive: true });
    fs.mkdirSync(legacyArchive, { recursive: true });

    const tgLegacy = resolveTenantPaths({ platform: "telegram", accountId: "61550001" }, sandbox);
    expect(tgLegacy.isLegacyFallback).toBe(true);
    expect(tgLegacy.groupsDir).toBe(path.join(sandbox, ".bot", "groups"));

    const plan = buildTenantMigrationPlan("61550001", sandbox);
    expect(plan.items.some((i) => i.exists && i.from === path.join(sandbox, ".bot", "groups"))).toBe(true);
    expect(plan.targetRoot).toBe(path.join(sandbox, ".bot", "channels", "telegram", "61550001"));

    const discovered = discoverChannels(sandbox);
    expect(discovered).toHaveLength(1);
    expect(discovered[0]).toMatchObject({ platform: "telegram", accountId: "61550001", mode: "legacy", groupCount: 1 });
  });

  it("registers and manages multiple platform adapters via ChannelRegistry", async () => {
    const events: string[] = [];
    const makeAdapter = (platform: "telegram" | "discord", accountId: string): ChannelAdapter => ({
      tenant: { platform, accountId },
      platform,
      start: async () => { events.push(`start:${platform}:${accountId}`); },
      stop: async () => { events.push(`stop:${platform}:${accountId}`); },
      send: async (_action: OutboundAction) => ({ delivered: true, externalMessageId: `${platform}-1` }),
      onMessage: (_handler: (msg: InboundMessage) => Promise<void>) => {},
    });

    const registry = new ChannelRegistry();
    registry.register(makeAdapter("telegram", "bot_1"));
    registry.register(makeAdapter("discord", "bot_2"));
    expect(() => registry.register(makeAdapter("telegram", "bot_1"))).toThrow();

    await registry.startAll();
    await registry.stopAll();
    expect(events).toEqual([
      "start:telegram:bot_1",
      "start:discord:bot_2",
      "stop:telegram:bot_1",
      "stop:discord:bot_2",
    ]);
  });

  it("supports isolated CRUD for Zalo/WhatsApp accounts without leaking raw secrets", () => {
    const sandbox = makeTempSandbox();
    const saved = upsertChannelAccount(
      {
        platform: "zalo",
        accountId: "zalo_oa_01",
        displayName: "Zalo OA Demo",
        publicFields: { oaId: "123456" },
        secrets: { secretKey: "super_secret_zalo_key_999" },
      },
      sandbox,
    );
    expect(saved.platform).toBe("zalo");
    expect(saved.secretStatus.secretKey?.present).toBe(true);
    expect(JSON.stringify(saved)).not.toContain("super_secret_zalo_key_999");

    toggleChannelAccount("zalo", "zalo_oa_01", false, sandbox);
    const afterToggle = listChannelAccounts(sandbox).find((a) => a.accountId === "zalo_oa_01");
    expect(afterToggle?.enabled).toBe(false);

    upsertChannelAccount(
      {
        platform: "whatsapp",
        accountId: "wa_main",
        displayName: "WhatsApp Main",
        publicFields: { phoneNumberId: "998877" },
        secrets: { accessToken: "wa_token_secret_12345" },
      },
      sandbox,
    );
    expect(listChannelAccounts(sandbox)).toHaveLength(2);

    deleteChannelAccount("zalo", "zalo_oa_01", sandbox);
    expect(listChannelAccounts(sandbox).map((a) => a.accountId)).toEqual(["wa_main"]);
  });
});
