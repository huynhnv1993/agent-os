import { afterEach, describe, expect, it, vi } from "vitest";
import { MemberIdentityReader } from "../src/admin/member-identity.js";

afterEach(() => vi.restoreAllMocks());
const scope = { account: "91", chatId: -1001, messageId: 10 };
const identity = { userId: 7, displayName: "Account Member", username: "member" };

describe("account-backed member names", () => {
  it("reads account metadata without a bot token or analyzed profile", async () => {
    const source = vi.fn().mockResolvedValue(identity);
    const fetcher = vi.fn();
    const reader = new MemberIdentityReader("", fetcher, source);
    expect(await reader.read(7, scope)).toEqual(identity);
    expect(source).toHaveBeenCalledWith(7, scope, expect.any(AbortSignal));
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("queues all members with four active reads, deduplicates and isolates scopes", async () => {
    let active = 0, peak = 0;
    const source = vi.fn(async (userId: number) => { active++; peak = Math.max(peak, active); await Promise.resolve(); active--; return { ...identity, userId }; });
    const reader = new MemberIdentityReader("", vi.fn(), source);
    const calls = Array.from({ length: 12 }, (_, i) => reader.read(i + 1, scope));
    calls.push(reader.read(1, scope));
    expect(await Promise.all(calls)).toEqual([...Array.from({ length: 12 }, (_, i) => ({ ...identity, userId: i + 1 })), { ...identity, userId: 1 }]);
    expect({ count: source.mock.calls.length, peak }).toEqual({ count: 12, peak: 4 });
    await reader.read(1, scope);
    await reader.read(1, { ...scope, account: "92" });
    await reader.read(1, { ...scope, chatId: -1002 });
    expect(source).toHaveBeenCalledTimes(14);
  });

  it("keeps Bot API backoff separate from successful account reads", async () => {
    const source = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(identity);
    const fetcher = vi.fn().mockResolvedValue(new Response("limited", { status: 429 }));
    const reader = new MemberIdentityReader("fixture", fetcher, source);
    expect(await reader.read(8, scope)).toBeNull();
    expect(await reader.read(7, scope)).toEqual(identity);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps an expired known name explicitly stale on failure, then retries", async () => {
    const time = vi.spyOn(Date, "now").mockReturnValue(1000000);
    const source = vi.fn().mockResolvedValueOnce(identity).mockRejectedValueOnce(Error("Temporary")).mockResolvedValueOnce({ ...identity, displayName: "Updated Member" });
    const reader = new MemberIdentityReader("", vi.fn(), source);
    expect(await reader.read(7, scope)).toEqual(identity);
    time.mockReturnValue(1600001);
    expect(await reader.read(7, scope)).toEqual({ ...identity, stale: true });
    expect(await reader.read(7, scope)).toEqual({ ...identity, displayName: "Updated Member" });
    expect(source).toHaveBeenCalledTimes(3);
  });

  it("does not cache failed reads or accept another user's identity", async () => {
    const source = vi.fn().mockRejectedValueOnce(Error("Temporary")).mockResolvedValueOnce({ ...identity, userId: 8 }).mockResolvedValueOnce(identity);
    const reader = new MemberIdentityReader("", vi.fn(), source);
    expect(await reader.read(7, scope)).toBeNull();
    expect(await reader.read(7, scope)).toBeNull();
    expect(await reader.read(7, scope)).toEqual(identity);
    expect(source).toHaveBeenCalledTimes(3);
  });
});

describe("Telegram member metadata", () => {
  it("validates exact identity, combines name parts and caches concurrent reads", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true,
      result: { id: 7, type: "private", first_name: "Test", last_name: "Member", username: "test_member" } })));
    const reader = new MemberIdentityReader("fixture", fetcher);
    const result = { userId: 7, displayName: "Test Member", username: "test_member" };
    expect(await Promise.all([reader.read(7), reader.read(7)])).toEqual([result, result]);
    expect(await reader.read(7)).toEqual(result);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not accept a different user's metadata or a group title as a member name", async () => {
    for (const result of [{ id: 8, type: "private", first_name: "Wrong" }, { id: 7, type: "group", first_name: "Wrong" }]) {
      const reader = new MemberIdentityReader("fixture", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, result }))));
      expect(await reader.read(7)).toBeNull();
    }
  });
  it("bounds responses and backs off when Telegram rate limits", async () => {
    const oversized = new MemberIdentityReader("fixture", vi.fn().mockResolvedValue(new Response("x".repeat(65537))));
    expect(await oversized.read(7)).toBeNull();
    const fetcher = vi.fn().mockResolvedValue(new Response("rate limit", { status: 429 }));
    const reader = new MemberIdentityReader("fixture", fetcher);
    expect(await reader.read(7)).toBeNull(); expect(await reader.read(8)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
