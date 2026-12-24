import { describe, expect, it, vi } from "vitest";
import { Api } from "telegram";
import bigInt from "big-integer";
import { MemberAvatarReader, MemberAvatarUnavailableError, memberAvatarImage } from "../src/admin/member-avatar.js";
import { readTelegramMemberAvatar } from "../src/telegram/member-avatar.js";
import { ArchiveMemberReader } from "../src/admin/archive-members.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
// @ts-expect-error Existing vanilla browser module.
import { memberAvatarInitials, renderMemberAvatar } from "../src/admin/web/inspectors.js";

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const scope = { account: "91", chatId: -1001 };

describe("member avatar presentation", () => {
  it.each([
    ["Công Phạm ⚡️ 💎 (@acongpham)", "7", "CP"],
    ["Duy Nguyễn (@dndvn9)", "8", "DN"],
    ["hổconđãlớn (@whodmc)", "9", "H"],
    ["@PortgasDAce2xx", "10", "P"],
    ["Nở (@dndvn_bot [BOT])", "11", "N"],
    ["Chưa đồng bộ tên", "1299", "99"],
    ["Tài khoản đã xóa", "1299", "99"],
    ["", "1234", "34"],
    ["🧑‍💻", "12", "12"],
  ])("derives a readable local avatar for %s", (name, id, initials) => {
    expect(memberAvatarInitials(name, id)).toBe(initials);
  });

  it("keeps the real-photo request and source scope while providing escaped initials immediately", () => {
    const html = renderMemberAvatar({ group: "91:-1001", userId: 7, displayName: 'Duy Nguyễn <img src=x onerror="bad()">', messageId: 42, size: 36 });
    expect(html).toContain('role="img"');
    expect(html).toContain('message=42');
    expect(html).toContain('group=91%3A-1001');
    expect(html).toContain('class="member-avatar"');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain(' hidden');
  });
});

const botFetcher = () => vi.fn(async (url: string | URL | Request) => {
  if (String(url).endsWith("getUserProfilePhotos")) return Response.json({ ok: true, result: { photos: [[{ file_id: "fixture" }]] } });
  if (String(url).endsWith("getFile")) return Response.json({ ok: true, result: { file_path: "photos/fixture.png", file_size: png.length } });
  return new Response(png);
});

describe("queued member avatars", () => {
  it("queues more than four members and deduplicates the same scoped request", async () => {
    let active = 0, peak = 0;
    const source = vi.fn(async () => { active++; peak = Math.max(peak, active); await Promise.resolve(); active--; return png; });
    const fetcher = botFetcher();
    const reader = new MemberAvatarReader("fixture", fetcher, source);
    const requests = Array.from({ length: 12 }, (_, index) => reader.read(index + 1, scope));
    requests.push(reader.read(1, scope));
    expect(await Promise.all(requests)).toEqual(Array.from({ length: 13 }, () => ({ body: png, mime: "image/png" })));
    expect({ calls: source.mock.calls.length, peak, botCalls: fetcher.mock.calls.length }).toEqual({ calls: 12, peak: 4, botCalls: 0 });
    await reader.read(1, scope); expect(source).toHaveBeenCalledTimes(12);
    await reader.read(1, { ...scope, account: "92" }); expect(source).toHaveBeenCalledTimes(13);
  });

  it("reports bounded queue overflow as temporary failure, never an absent photo", async () => {
    const source = vi.fn(async () => { await Promise.resolve(); return png; });
    const reader = new MemberAvatarReader("", undefined, source);
    const results = await Promise.allSettled(Array.from({ length: 70 }, (_, i) => reader.read(i + 1, scope)));
    expect(results.filter(r => r.status === "fulfilled")).toHaveLength(68);
    expect(results.filter(r => r.status === "rejected").map(r => r.reason)).toEqual([
      expect.any(MemberAvatarUnavailableError), expect.any(MemberAvatarUnavailableError),
    ]);
    expect(source).toHaveBeenCalledTimes(68);
  });

  it("falls back to Bot API when account photos are absent or unavailable", async () => {
    for (const source of [vi.fn(async () => null), vi.fn(async () => { throw Error("Temporary account error"); })]) {
      const fetcher = botFetcher();
      const reader = new MemberAvatarReader("fixture", fetcher, source);
      expect(await reader.read(7, scope)).toEqual({ body: png, mime: "image/png" });
      expect(fetcher).toHaveBeenCalledTimes(3);
    }
  });

  it("keeps Bot API rate limiting separate from available account photos", async () => {
    const fetcher = vi.fn(async () => new Response("limited", { status: 429 }));
    const source = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(png);
    const reader = new MemberAvatarReader("fixture", fetcher, source);
    await expect(reader.read(7, scope)).rejects.toBeInstanceOf(MemberAvatarUnavailableError);
    expect(await reader.read(8, scope)).toEqual({ body: png, mime: "image/png" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("validates downloaded bytes and does not cache transient source failures", async () => {
    expect(memberAvatarImage(Buffer.from('<svg onload="bad()"/>'))).toBeNull();
    expect(memberAvatarImage(Buffer.concat([png, Buffer.alloc(512 * 1024)]))).toBeNull();
    const source = vi.fn().mockRejectedValueOnce(Error("Temporary")).mockResolvedValue(png);
    const reader = new MemberAvatarReader("", undefined, source);
    await expect(reader.read(7, scope)).rejects.toBeInstanceOf(MemberAvatarUnavailableError);
    expect(await reader.read(7, scope)).toEqual({ body: png, mime: "image/png" });
  });
});

function telegramFixture() {
  const photo = new Api.UserProfilePhoto({ photoId: bigInt(123), dcId: 1 });
  const user = new Api.User({ id: bigInt(7), accessHash: bigInt(1), firstName: "Fixture", photo });
  const message = new Api.Message({ id: 10, peerId: new Api.PeerChat({ chatId: bigInt(1001) }),
    fromId: new Api.PeerUser({ userId: bigInt(7) }), date: 1, message: "Fixture" });
  Object.assign(message, { getSender: vi.fn(async () => user) });
  const client = { getMe: vi.fn(async () => new Api.User({ id: bigInt(91) })), getEntity: vi.fn(async () => user),
    getMessages: vi.fn(async () => [message]), downloadFile: vi.fn(async () => png) };
  return { client, user, message };
}

describe("account profile-photo adapter", () => {
  it("locates an approved avatar through the connected account's group and verifies the live sender", async () => {
    const { client, message } = telegramFixture();
    const scan = vi.spyOn(ArchiveMemberReader.prototype, "scan").mockResolvedValue({
      group: null, members: new Map([[7, { count: 1, firstAt: "", lastAt: "", messageId: 10 }]]),
      limited: false, unreadable: 0, scanned: 1,
    });
    try {
      const lookup = () => readTelegramMemberAvatar(client as never, 7, { account: "bot", chatId: -1001 },
        new AbortController().signal, new SandboxFs(process.cwd()));
      expect(await lookup()).toEqual(png);
      expect(scan).toHaveBeenCalledWith({ account: "91", chatId: -1001,
        base: ".bot/account-archive/91/groups/m1001" }, { remaining: 384 });
      expect(client.getMessages).toHaveBeenCalledWith(-1001, { ids: [10] });
      message.fromId = new Api.PeerUser({ userId: bigInt(8) });
      expect(await lookup()).toBeNull();
      expect(client.getEntity).not.toHaveBeenCalled();
      expect(client.downloadFile).toHaveBeenCalledTimes(1);
    } finally { scan.mockRestore(); }
  });
  it("uses exact source sender evidence and downloads the small profile photo", async () => {
    const { client } = telegramFixture();
    expect(await readTelegramMemberAvatar(client as never, 7, { ...scope, messageId: 10 }, new AbortController().signal)).toEqual(png);
    expect(client.getMessages).toHaveBeenCalledWith(-1001, { ids: [10] });
    expect(client.getEntity).not.toHaveBeenCalled();
    expect(client.downloadFile.mock.calls[0]?.[0]).toMatchObject({ big: false, photoId: bigInt(123) });
  });

  it("denies another account, wrong sender/group, protected source and mismatched entity", async () => {
    for (const variant of ["account", "sender", "group", "protected", "entity"] as const) {
      const { client, message, user } = telegramFixture();
      if (variant === "sender") message.fromId = new Api.PeerUser({ userId: bigInt(8) });
      if (variant === "group") message.peerId = new Api.PeerChat({ chatId: bigInt(1002) });
      if (variant === "protected") message.noforwards = true;
      if (variant === "entity") user.id = bigInt(8);
      expect(await readTelegramMemberAvatar(client as never, 7, { ...scope, account: variant === "account" ? "92" : "91", messageId: 10 }, new AbortController().signal)).toBeNull();
      expect(client.downloadFile).not.toHaveBeenCalled();
    }
  });

  it("honors cancellation and rechecks the download byte limit", async () => {
    const { client } = telegramFixture();
    const controller = new AbortController(); controller.abort();
    await expect(readTelegramMemberAvatar(client as never, 7, scope, controller.signal)).rejects.toThrow();
    expect(client.getMe).not.toHaveBeenCalled();
    client.downloadFile.mockResolvedValue(Buffer.alloc(512 * 1024 + 1));
    expect(await readTelegramMemberAvatar(client as never, 7, scope, new AbortController().signal)).toBeNull();
  });
});
