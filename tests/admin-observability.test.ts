import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { ConsoleData } from "../src/admin/console-data.js";
import { MemberAvatarReader } from "../src/admin/member-avatar.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("console-trace-")) throw new Error("Invalid fixture");
    await fs.rm(root, { recursive: true, force: true });
  }
});
async function fixture(avatars?: MemberAvatarReader) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "console-trace-")); roots.push(root);
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const memory = new GroupMemoryDb(sandbox);
  await memory.recordInteraction({ chatId: -1001, userId: 7, speaker: "Member", kind: "qa",
    question: "checkpoint archive", answer: "Persist durable checkpoint archive before advancing" });
  memory.closeAll();
  const file = path.join(root, ".bot/groups/m1001/memory.sqlite");
  return { root, sandbox, file, data: new ConsoleData(sandbox, {}, avatars) };
}

describe("observable read-only diagnostics", () => {
  it("records actual source searches and context while skipping model, publication and learning", async () => {
    const { data, file } = await fixture(); const before = await fs.readFile(file);
    const result = await data.retrieval("bot:-1001", "checkpoint archive");
    expect(result.hits).toHaveLength(1);
    expect(result.trace.map(s => [s.id, s.status])).toEqual([
      ["normalize", "done"], ["knowledge", "done"], ["qa", "done"], ["decisions", "done"],
      ["documents", "done"], ["vector", "skipped"], ["rank", "done"], ["context", "done"],
      ["generation", "skipped"], ["publication", "skipped"], ["learning", "skipped"],
    ]);
    expect(result.contextPreview).toContain("checkpoint");
    expect(result.trace.every(s => s.durationMs >= 0)).toBe(true);
    expect(await fs.readFile(file)).toEqual(before);
  });
  it("reports the token threshold and source failures instead of false successful searches", async () => {
    const { data, file } = await fixture();
    const single = await data.retrieval("bot:-1001", "checkpoint");
    expect(single.trace.find(s => s.id === "qa")).toMatchObject({ status: "skipped", count: 0 });
    const db = new DatabaseSync(file); db.exec("DROP TABLE interactions_fts"); db.close();
    const broken = await data.retrieval("bot:-1001", "checkpoint archive");
    expect(broken.trace.find(s => s.id === "qa")).toMatchObject({ status: "error", count: 0 });
    expect(broken.hits).toEqual([]);
  });
  it("distinguishes blocked connectivity, stored evidence and untested generation", async () => {
    const { data } = await fixture();
    const result = await data.diagnostics("bot:-1001");
    expect(result.checks.filter(s => ["connection", "worker", "generation", "domain-action"].includes(s.id))
      .map(s => [s.id, s.status])).toEqual([["connection", "blocked"], ["worker", "blocked"],
        ["domain-action", "blocked"], ["generation", "unverified"]]);
    expect(result.runId).toBeTruthy();
  });
  it("does not request photos of opted-out or unrelated members, even when cached", async () => {
    const reader = new MemberAvatarReader("fixture");
    const read = vi.spyOn(reader, "read").mockResolvedValue(null);
    const { data, file } = await fixture(reader);
    const db = new DatabaseSync(file);
    db.prepare("INSERT INTO member_insights (user_id,display_name,opt_out,updated_at) VALUES (?,?,?,?)")
      .run(7, "Member", 1, "2026-12-15"); db.close();
    await expect(data.avatar("bot:-1001", 7)).rejects.toMatchObject({ status: 404 });
    await expect(data.avatar("bot:-1001", 8)).rejects.toMatchObject({ status: 404 });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("bounded Telegram avatar reads", () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6J0EAAAAASUVORK5CYII=", "base64");
  const json = (result: unknown) => Response.json({ ok: true, result });
  it("deduplicates reads and returns image bytes without a credential URL", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ photos: [[{ file_id: "photo" }]] }))
      .mockResolvedValueOnce(json({ file_path: "photos/avatar.png", file_size: png.length }))
      .mockResolvedValueOnce(new Response(png));
    const reader = new MemberAvatarReader("fixture", fetcher);
    const [a, b] = await Promise.all([reader.read(7), reader.read(7)]);
    expect(a).toEqual({ mime: "image/png", body: png }); expect(b).toEqual(a);
    expect(await reader.read(7)).toEqual(a); expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("rejects external paths and non-image responses", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ photos: [[{ file_id: "photo" }]] }))
      .mockResolvedValueOnce(json({ file_path: "https://other.invalid/x.png" }));
    expect(await new MemberAvatarReader("fixture", fetcher).read(7)).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
    fetcher.mockReset().mockResolvedValueOnce(json({ photos: [[{ file_id: "photo" }]] }))
      .mockResolvedValueOnce(json({ file_path: "photos/avatar.png" }))
      .mockResolvedValueOnce(new Response("<html>not an image</html>"));
    expect(await new MemberAvatarReader("fixture", fetcher).read(7)).toBeNull();
  });
  it("stops downloading immediately when the declared image size exceeds the limit", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetcher = vi.fn().mockResolvedValueOnce(json({ photos: [[{ file_id: "photo" }]] }))
      .mockResolvedValueOnce(json({ file_path: "photos/avatar.png" }))
      .mockResolvedValueOnce(new Response(body, { headers: { "Content-Length": String(512 * 1024 + 1) } }));
    expect(await new MemberAvatarReader("fixture", fetcher).read(7)).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("bounds streamed bytes when the response omits Content-Length", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json({ photos: [[{ file_id: "photo" }]] }))
      .mockResolvedValueOnce(json({ file_path: "photos/avatar.png" }))
      .mockResolvedValueOnce(new Response(Buffer.alloc(512 * 1024 + 1)));
    expect(await new MemberAvatarReader("fixture", fetcher).read(7)).toBeNull();
  });
});
