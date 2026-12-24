import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AccountArchiveStore } from "../src/storage/account-archive-store.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { ConsoleData } from "../src/admin/console-data.js";
import { MemberAvatarReader } from "../src/admin/member-avatar.js";
import { readMemberRegistrations } from "../src/admin/member-registration.js";
// @ts-expect-error Existing vanilla browser module.
import { renderMembers, renderMemberRegistration, renderMemberTree } from "../src/admin/web/inspectors.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "admin-registration-"));
  cleanups.push(async () => {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("admin-registration-")) throw Error("Invalid fixture");
    await fs.rm(root, { recursive: true, force: true });
  });
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const store = new AccountArchiveStore(sandbox, "91", 0);
  await store.write(`${store.group(-1001)}/group.json`, { chatId: -1001, title: "Fixture", protected: false });
  for (const userId of [7, 8]) await store.saveMessage({ chatId: -1001, messageId: userId, senderId: String(userId),
    text: "Fixture", date: "2026-12-16T00:00:00Z", outgoing: false, raw: {} });
  const file = await sandbox.resolveSafePath(".bot/faces.sqlite");
  const db = new DatabaseSync(file);
  db.exec("CREATE TABLE face_templates (id TEXT, user_id INTEGER, embedding BLOB, created_at TEXT)");
  const insert = db.prepare("INSERT INTO face_templates VALUES (?,?,?,?)");
  for (const [id, user] of [["a", 7], ["b", 7], ["c", 8], ["d", 99]]) insert.run(id, user, Buffer.from("private-vector-fixture"), "2026-12-10T08:07:57Z");
  db.close();
  const memory = new GroupMemoryDb(sandbox); cleanups.push(async () => memory.closeAll());
  return { root, sandbox, store, file, memory };
}

describe("member registration projection", () => {
  it("returns only authorized exact-ID metadata without modifying the database", async () => {
    const { sandbox, memory, file } = await fixture();
    await memory.setMemberOptOut(-1001, 8, "Hidden", true);
    const data = new ConsoleData(sandbox, {});
    const before = await fs.readFile(file);
    const members = await data.members("91:-1001");
    expect(members.items.map(m => ({ id: Number(m.userId), registration: m.faceRegistration }))).toEqual([
      { id: 7, registration: { state: "registered", sampleCount: 2, lastRegisteredAt: "2026-12-10T08:07:57Z" } },
      { id: 91, registration: { state: "not_registered", sampleCount: 0, lastRegisteredAt: null } },
    ]);
    const tree = await data.memberTree("91:-1001", 7);
    expect(tree.member.faceRegistration).toEqual(members.items[0]!.faceRegistration);
    expect(JSON.stringify(members)).not.toMatch(/embedding|private-vector-fixture|registered_by/);
    expect(await fs.readFile(file)).toEqual(before);
    await expect(data.memberTree("91:-1001", 99)).rejects.toMatchObject({ status: 404 });
    await expect(new ConsoleData(sandbox, { DISABLED_GROUP_IDS: "-1001" }).members("91:-1001")).rejects.toMatchObject({ status: 403 });
    expect(renderMembers(members, 0, "91:-1001")).toContain("Đã đăng ký khuôn mặt · 2 mẫu");
    expect(renderMemberTree(tree, "91:-1001")).toContain("Đã đăng ký khuôn mặt · 2 mẫu");
  });

  it("distinguishes absent data from an unreadable store and does not create a database", async () => {
    const { sandbox } = await fixture();
    const empty = new SandboxFs(await sandbox.resolveSafePath("empty")); await empty.ensureRoot();
    expect((await readMemberRegistrations(empty, [7])).get(7)?.state).toBe("not_registered");
    expect(await empty.exists(".bot/faces.sqlite")).toBe(false);
    await empty.makeDir(".bot"); await fs.writeFile(await empty.resolveSafePath(".bot/faces.sqlite"), "corrupt");
    const failed = (await readMemberRegistrations(empty, [7])).get(7);
    expect(failed?.state).toBe("unavailable");
    expect(renderMemberRegistration(failed)).toContain("Chưa đọc được trạng thái");
  });

  it("revalidates source deletion and opt-out after an asynchronous avatar download", async () => {
    for (const change of ["deleted", "opt-out"] as const) {
      const { sandbox, store, memory } = await fixture();
      const source = vi.fn(async () => {
        if (change === "deleted") await store.markDeleted(-1001, [7]);
        else await memory.setMemberOptOut(-1001, 7, "Member", true);
        return Buffer.from([255, 216, 255]);
      });
      const data = new ConsoleData(sandbox, {}, new MemberAvatarReader("", undefined, source));
      await expect(data.avatar("91:-1001", 7, 7)).rejects.toMatchObject({ status: 404 });
      expect(source).toHaveBeenCalledTimes(1);
    }
  });
});
