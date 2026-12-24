import { describe, expect, it, vi } from "vitest";
import { AdminGuard, type TelegramMembershipApi } from "../src/security/admin-guard.js";

describe("AdminGuard", () => {
  const createGuard = (allowedGroups: number[] = []) =>
    new AdminGuard({
      ownerIds: new Set([1001]),
      allowedGroupIds: new Set(allowedGroups),
      cacheTtlMs: 30_000,
      memberCooldownMs: 5_000,
    });

  it("resolves owner, admin, member, and denied roles accurately", async () => {
    const api: TelegramMembershipApi = {
      getChatMember: vi.fn(async (_chatId, userId) => {
        if (userId === 2001) return { status: "administrator" };
        if (userId === 2002) return { status: "creator" };
        return { status: "member" };
      }),
    };

    const guard = createGuard([-100555]);

    expect(await guard.resolveCallerRole(api, "private", 1001, 1001)).toBe("owner");
    expect(await guard.resolveCallerRole(api, "private", 9999, 9999)).toBe("denied");
    expect(await guard.resolveCallerRole(api, "supergroup", -100555, 2001)).toBe("admin");
    expect(await guard.resolveCallerRole(api, "supergroup", -100555, 2002)).toBe("admin");
    expect(await guard.resolveCallerRole(api, "supergroup", -100555, 3001)).toBe("member");
    expect(await guard.resolveCallerRole(api, "supergroup", -100999, 2001)).toBe("denied");
  });

  it("verifies bot admin status before publishing and fails closed on API error", async () => {
    const guard = createGuard();

    const adminBotApi: TelegramMembershipApi = {
      getChatMember: vi.fn(async () => ({ status: "administrator" })),
    };
    const ok = await guard.verifyBotCanPublish(adminBotApi, -1001, 777, "photo");
    expect(ok.allowed).toBe(true);

    guard.clearCache();
    const memberBotApi: TelegramMembershipApi = {
      getChatMember: vi.fn(async () => ({ status: "member" })),
    };
    const deniedMember = await guard.verifyBotCanPublish(memberBotApi, -1001, 777, "link");
    expect(deniedMember.allowed).toBe(false);

    guard.clearCache();
    const failingApi: TelegramMembershipApi = {
      getChatMember: vi.fn(async () => {
        throw new Error("Telegram unreachable");
      }),
    };
    const deniedErr = await guard.verifyBotCanPublish(failingApi, -1001, 777, "photo");
    expect(deniedErr.allowed).toBe(false);
  });

  it("enforces member cooldown window", () => {
    const guard = createGuard();
    expect(guard.checkMemberCooldown(-1001, 3001, 10_000)).toBe(0);
    expect(guard.checkMemberCooldown(-1001, 3001, 12_000)).toBe(3_000);
    expect(guard.checkMemberCooldown(-1001, 3001, 15_001)).toBe(0);
  });

  it("allows member bot to publish when requireBotAdminToPublish is false, while blocking kicked/restricted", async () => {
    const relaxedGuard = new AdminGuard({
      ownerIds: new Set([1001]),
      allowedGroupIds: new Set(),
      cacheTtlMs: 30_000,
      memberCooldownMs: 0,
      requireBotAdminToPublish: false,
    });

    const memberApi: TelegramMembershipApi = {
      getChatMember: vi.fn(async () => ({ status: "member" })),
    };
    expect((await relaxedGuard.verifyBotCanPublish(memberApi, -1001, 777, "photo")).allowed).toBe(true);

    relaxedGuard.clearCache();
    const restrictedApi: TelegramMembershipApi = {
      getChatMember: vi.fn(async () => ({ status: "restricted", can_send_photos: false })),
    };
    expect((await relaxedGuard.verifyBotCanPublish(restrictedApi, -1001, 777, "photo")).allowed).toBe(false);

    relaxedGuard.clearCache();
    const kickedApi: TelegramMembershipApi = {
      getChatMember: vi.fn(async () => ({ status: "kicked" })),
    };
    expect((await relaxedGuard.verifyBotCanPublish(kickedApi, -1001, 777, "link")).allowed).toBe(false);
  });
});
