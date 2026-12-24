import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { Bot } from "grammy";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { installReplyGuard, mentionRequest, protectMentions } from "../src/telegram/reply-guard.js";

let root: string;
let db: GroupMemoryDb;
let roster: MemberRosterStore;
const chat = -701;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "telegram-replies-"));
  const sandbox = new SandboxFs(root);
  await sandbox.ensureRoot();
  db = new GroupMemoryDb(sandbox);
  roster = new MemberRosterStore(sandbox);
  await roster.recordMember(chat, { userId: 7, username: "example_user", displayName: "Example" });
});
afterEach(async () => {
  db.closeAll();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});

function incoming(question: string, userId = 7, answer = "") {
  return db.recordInteraction({ chatId: chat, userId, speaker: "Sample", question, answer, kind: "qa" });
}

it("recognizes self refusals without reversing them or acting on quotes and third-party requests", () => {
  expect(mentionRequest("Từ giờ hội thảo cấm tag anh nhé Bot.".normalize("NFD"))).toEqual({ action: "deny", topic: "hoi thao" });
  expect(mentionRequest("Từ giờ lễ hội cấm tag tôi nhé.")).toEqual({ action: "deny", topic: "le hoi" });
  expect(mentionRequest("Anh hỏi cấm tag anh nhé.")).toBeUndefined();
  expect(mentionRequest("Anh hoi cam tag anh nhe.")).toBeUndefined();
  expect(mentionRequest("Từ giờ thể thao cấm tag anh nhé Bot.")).toEqual({ action: "deny", topic: "the thao" });
  expect(mentionRequest("Tao cấm mày tag tao mà. Đọc hiểu kiểu gì đấy.")).toEqual({ action: "remind", topic: "" });
  expect(mentionRequest("Đừng tag em khi nói về ăn trưa nhé")).toEqual({ action: "deny", topic: "an trua" });
  expect(mentionRequest("Không được tag tôi nữa!")).toEqual({ action: "deny", topic: "" });
  expect(mentionRequest("Cho phép tag mình lại nhé")).toEqual({ action: "allow", topic: "" });
  for (const text of ["Anh An nói “đừng tag anh”", "Đừng tag anh Hải", "Không cấm tag em", "Tag anh nhé",
    "Tại sao không tag anh?", "Cấm tag @someone", "Anh ấy bảo đừng tag anh", "Ví dụ: cấm tag tôi.", "Từ giờ cấm tag anh ấy."]) {
    expect(mentionRequest(text), text).toBeUndefined();
  }
});

it("matches a previously accented topic even when the next request is unaccented", async () => {
  await incoming("Từ giờ lễ hội cấm tag tôi nhé.");
  const payload = { chat_id: chat, text: "@example_user cùng tham gia nhé" };
  expect((await protectMentions(db, roster, payload, "Mời đi le hoi")).text).toBe("example_user cùng tham gia nhé");
  expect(await protectMentions(db, roster, payload, "Mời đi du lịch")).toEqual(payload);
});

it("preserves a topic on correction, checks current request as well as outgoing caption, and permits unrelated invitations", async () => {
  await incoming("Từ giờ thể thao cấm tag anh nhé Bot.");
  await incoming("Tao cấm mày tag tao mà. Đọc hiểu kiểu gì đấy.");
  db.closeAll();
  const text = "@Example_User đi cùng @other_user nhé!";
  const payload = { chat_id: chat, text };
  const apply = (request: string) => protectMentions(db, roster, payload, request);
  expect((await apply("Mời anh ấy nói về thể thao")).text).toBe("Example_User đi cùng @other_user nhé!");
  expect((await apply("Mời đi cà phê")).text).toBe(text);
  expect((await protectMentions(db, roster, { chat_id: chat, caption: text + " Thể thao" })).caption).not.toContain("@Example_User");
  expect((await protectMentions(db, roster, { chat_id: -702, text }, "thể thao")).text).toBe(text);
  await incoming("Từ giờ đừng tag anh nữa.");
  expect((await apply("cà phê")).text).not.toContain("@Example_User");
  await incoming("Cho phép tag anh lại nhé.", 9);
  expect((await apply("cà phê")).text).not.toContain("@Example_User");
  await incoming("Cho phép tag anh lại nhé.");
  expect((await apply("thể thao")).text).toBe(text);
});

it("filters Telegram entities and links without corrupting offsets or mutating the source", async () => {
  await incoming("Đừng tag em nữa.");
  const text = "🔥 @example_user và Bạn";
  const allowed = { type: "bold", offset: text.indexOf("Bạn"), length: 3 };
  const entities = [{ type: "text_mention", offset: 3, length: 13, user: { id: 7 } },
    { type: "text_link", offset: 3, length: 13, url: "tg://user?id=7" }, allowed];
  const output = await protectMentions(db, roster, { chat_id: chat, text, entities });
  expect(output.entities).toEqual([{ ...allowed, offset: allowed.offset - 1 }]);
  expect(output.text.slice(output.entities[0]!.offset)).toBe("Bạn");
  expect(entities).toHaveLength(3);
  expect((await protectMentions(db, roster, { chat_id: chat, text: "test@example_user.com" })).text).toBe("test@example_user.com");
  expect((await protectMentions(db, roster, { chat_id: chat, text: "[Bạn](tg://user?id=7)" })).text).not.toContain("tg://user");
});

it("never treats a bot answer or another person's statement as this member's consent", async () => {
  await incoming("Bàn về cuộc họp", 7, "Từ giờ đừng tag anh");
  await incoming("Từ giờ đừng tag tôi nữa.", 8);
  const payload = { chat_id: chat, text: "@example_user đi chơi" };
  expect(await protectMentions(db, roster, payload)).toEqual(payload);
});

it("runs the production grammY guard without a real network call, even for a caption or an internal envelope", async () => {
  await incoming("Từ giờ dự án xanh cấm tag tôi.");
  const bot = new Bot("123:test", { botInfo: { id: 1, is_bot: true, first_name: "Bot", username: "fixture_bot" } as never });
  const posted = vi.fn();
  bot.api.config.use(async (_prev, method, payload) => {
    posted(method, payload);
    return { ok: true, result: { message_id: 10 } } as never;
  });
  installReplyGuard(bot, db, roster);
  bot.on("message:text", async ctx => { await ctx.replyWithPhoto("test-photo", { caption: "@example_user xem ảnh nhé" }); });
  await bot.handleUpdate({ update_id: 1, message: { message_id: 4, date: 1, chat: { id: chat, type: "supergroup", title: "Fixture" },
    from: { id: 33, is_bot: false, first_name: "Someone" }, text: "Tin dự án xanh" } });
  expect(posted).toHaveBeenCalledWith("sendPhoto", expect.objectContaining({ caption: "example_user xem ảnh nhé" }));
  await bot.api.sendMessage(chat, '{"reply":"","actions":[{"type":"generate_photo","prompt":"SECRET"}]}');
  expect(posted.mock.calls.at(-1)?.[1].text).not.toMatch(/SECRET|generate_photo/);
});
