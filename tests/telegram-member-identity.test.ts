import { describe, expect, it, vi } from "vitest";
import { Api } from "telegram";
import bigInt from "big-integer";
import { readTelegramMemberIdentity } from "../src/telegram/member-identity.js";

const scope = { account: "91", chatId: -1001, messageId: 10 };
function fixture() {
  const user = new Api.User({ id: bigInt(7), firstName: "Duy", lastName: "Nguyễn", username: "fixture_member" });
  const message = new Api.Message({ id: 10, peerId: new Api.PeerChat({ chatId: bigInt(1001) }),
    fromId: new Api.PeerUser({ userId: bigInt(7) }), date: 1, message: "Fixture" });
  const sender = vi.fn(async () => user);
  Object.assign(message, { getSender: sender });
  const client = { getMe: vi.fn(async () => new Api.User({ id: bigInt(91) })),
    getMessages: vi.fn(async () => [message]), getEntity: vi.fn(async () => user) };
  return { client, user, message, sender };
}

describe("account identity adapter", () => {
  it("resolves exact source metadata without photo, bot interaction or profile analysis", async () => {
    const { client } = fixture();
    expect(await readTelegramMemberIdentity(client as never, 7, scope, new AbortController().signal))
      .toEqual({ userId: 7, displayName: "Duy Nguyễn", username: "fixture_member" });
    expect(client.getMessages).toHaveBeenCalledWith(-1001, { ids: [10] });
    expect(client.getEntity).not.toHaveBeenCalled();
  });

  it.each(["account", "message", "group", "sender", "protected", "entity"])("rejects mismatched %s evidence", async variant => {
    const { client, user, message } = fixture();
    if (variant === "message") message.id = 11;
    if (variant === "group") message.peerId = new Api.PeerChat({ chatId: bigInt(1002) });
    if (variant === "sender") message.fromId = new Api.PeerUser({ userId: bigInt(8) });
    if (variant === "protected") message.noforwards = true;
    if (variant === "entity") user.id = bigInt(8);
    expect(await readTelegramMemberIdentity(client as never, 7, { ...scope, account: variant === "account" ? "92" : "91" }, new AbortController().signal)).toBeNull();
    expect(client.getEntity).not.toHaveBeenCalled();
  });

  it("marks a deleted Telegram account explicitly instead of using an old name", async () => {
    const { client, user } = fixture(); user.deleted = true;
    expect(await readTelegramMemberIdentity(client as never, 7, scope, new AbortController().signal))
      .toEqual({ userId: 7, displayName: "Tài khoản đã xóa", username: null, deleted: true });
  });

  it("supports username-only users and sanitizes display metadata", async () => {
    const { client, user } = fixture();
    user.firstName = "\u0000"; user.lastName = " "; user.username = "fixture_member\n";
    expect(await readTelegramMemberIdentity(client as never, 7, scope, new AbortController().signal))
      .toEqual({ userId: 7, displayName: "@fixture_member", username: "fixture_member" });
    user.firstName = "A".repeat(200);
    expect((await readTelegramMemberIdentity(client as never, 7, scope, new AbortController().signal))?.displayName).toHaveLength(128);
  });

  it("honors cancellation before network access and after sender resolution", async () => {
    const { client, sender, user } = fixture();
    const stopped = new AbortController(); stopped.abort();
    await expect(readTelegramMemberIdentity(client as never, 7, scope, stopped.signal)).rejects.toThrow();
    expect(client.getMe).not.toHaveBeenCalled();
    const during = new AbortController(); sender.mockImplementationOnce(async () => { during.abort(); return user; });
    await expect(readTelegramMemberIdentity(client as never, 7, scope, during.signal)).rejects.toThrow();
  });
});
