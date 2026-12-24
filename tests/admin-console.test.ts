import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import http from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsoleData } from "../src/admin/console-data.js";
import { createConsoleServer, startAdminConsole } from "../src/admin/console-server.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { initCognitiveTables } from "../src/storage/cognitive-schema.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  try { for (const dispose of cleanup.splice(0).reverse()) await dispose(); }
  finally { vi.restoreAllMocks(); vi.unstubAllEnvs(); }
});

async function fixture(config: Record<string, string> = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-console-"));
  cleanup.push(async () => {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("cucsuc-console-")) throw new Error("Invalid fixture root");
    await fs.rm(root, { recursive: true, force: true });
  });
  const sandbox = new SandboxFs(root);
  await sandbox.ensureRoot();
  const base = ".bot/account-archive/123/groups/m1001";
  const write = async (relative: string, value: unknown) => {
    const target = await sandbox.resolveSafePath(relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, JSON.stringify(value));
  };
  await write(`${base}/group.json`, { chatId: -1001, title: "Nhóm thử", protected: false });
  return { root, sandbox, base, write, data: new ConsoleData(sandbox, config) };
}

async function serverFixture() {
  const env = await fixture();
  const { server, bootstrap } = createConsoleServer(env.data, path.resolve("src/admin/web"));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve()); server.closeAllConnections();
  }));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test listener");
  const url = `http://127.0.0.1:${address.port}`;
  const login = async () => {
    const response = await fetch(`${url}/bootstrap/${bootstrap}`, { redirect: "manual" });
    return { response, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
  };
  return { ...env, url, login, bootstrap };
}

describe("owner console HTTP boundary", () => {
  it.each([
    { config: {}, environment: undefined, expected: "127.0.0.1" },
    { config: { ADMIN_BIND_HOST: "0.0.0.0" }, environment: undefined, expected: "0.0.0.0" },
    { config: { ADMIN_BIND_HOST: "127.0.0.1" }, environment: "0.0.0.0", expected: "0.0.0.0" },
  ])("starts the configured listener and retains local session boundaries: $expected", async ({ config, environment, expected }) => {
    vi.stubEnv("ADMIN_BIND_HOST", environment);
    const { sandbox } = await fixture();
    const probe = http.createServer();
    await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("No free test port");
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const created = vi.spyOn(http, "createServer");
    const running = await startAdminConsole(sandbox, config, { webRoot: path.resolve("src/admin/web"), port: address.port });
    cleanup.push(async () => running.close());
    const server = created.mock.results[0]?.value as http.Server;
    expect(server.address()).toMatchObject({ address: expected, port: address.port });
    expect(running.url).toBe(`http://127.0.0.1:${address.port}/`);
    const page = await fetch(running.url);
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBeNull();
    expect((await fetch(`${running.url}api/overview`)).status).toBe(401);
    expect((await fetch(running.url, { headers: { origin: "https://foreign.invalid" } })).status).toBe(403);
  });

  it("rejects unsupported bind addresses before writing a console session", async () => {
    vi.stubEnv("ADMIN_BIND_HOST", undefined);
    const { sandbox } = await fixture();
    await expect(startAdminConsole(sandbox, { ADMIN_BIND_HOST: "192.0.2.1" }))
      .rejects.toThrow("ADMIN_BIND_HOST must be");
    expect(await sandbox.exists(".bot/maintenance/admin-console-session.json")).toBe(false);
  });

  it("serves the knowledge scene modules locally with script MIME and existing CSP", async () => {
    const {url}=await serverFixture();
    for(const name of ['knowledge-network.js','knowledge-network-view.js','knowledge-space.js','knowledge-space-state.js','knowledge-overview.js']){
      const response=await fetch(`${url}/${name}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/javascript');
      expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
      expect(await response.text()).toContain('export function');
    }
  });
  it("serves the owner directory without reading archive contents or waiting for overview", async () => {
    const { url, login, data, sandbox, write } = await serverFixture();
    await write(".bot/heartbeat.json", { mtprotoOk: true, updatedAt: "2026-12-15T00:00:00Z", unrelated: "private" });
    const overview = vi.spyOn(data, "overview");
    const paths = vi.spyOn(sandbox, "resolveSafePath");
    expect((await fetch(url + "/api/groups")).status).toBe(401);
    const { cookie } = await login();
    const response = await fetch(url + "/api/groups", { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      at: expect.any(String), issues: [], excluded: [],
      runtime: { mtprotoOk: true, updatedAt: "2026-12-15T00:00:00Z" },
      groups: [{ key: "123:-1001", chatId: -1001, title: "Nhóm thử", account: "123", archived: true }]
    });
    expect(overview).not.toHaveBeenCalled();
    expect(paths.mock.calls.filter(([p]) => /messages|media-jobs|checkpoint|coverage|sqlite|rag-index/.test(p))).toEqual([]);
  });

  it("authenticates the monitor, validates filters and leaves the action ledger unchanged", async () => {
    const {url,login,sandbox}=await serverFixture();
    expect((await fetch(`${url}/api/task-monitor`)).status).toBe(401);
    const {cookie}=await login();
    const response=await fetch(`${url}/api/task-monitor`,{headers:{cookie}});
    expect(response.status).toBe(200);expect(await response.json()).toMatchObject({total:0,items:[],active:null,worker:{state:"unknown"}});
    for(const query of ["offset=-1","offset=1.5","phase=imaginary","action=write_files"]){
      expect((await fetch(`${url}/api/task-monitor?${query}`,{headers:{cookie}})).status).toBe(400);
    }
    expect(await sandbox.exists(".bot/maintenance/action-requests.jsonl")).toBe(false);
  });
  it("protects bulk writes with the same session and origin gates and serves new scoped reads", async () => {
    const { url, login, write, sandbox } = await serverFixture();
    await write(".bot/maintenance/action-worker.json", { version: 2, at: new Date().toISOString(), supportedActions: ["extract_domains"] });
    const { cookie } = await login();
    const body = JSON.stringify({ all: true, action: "extract_domains" });
    expect((await fetch(`${url}/api/action`, { method: "POST", headers: { cookie }, body })).status).toBe(403);
    expect((await fetch(`${url}/api/action`, { method: "POST", headers: { origin: url }, body })).status).toBe(401);
    const posted = await fetch(`${url}/api/action`, { method: "POST", headers: { cookie, origin: url }, body });
    expect(posted.status).toBe(202);
    expect(await posted.json()).toMatchObject({ results: [{ status: "queued" }] });
    const statuses = [];
    for (const route of ["bulk-status", "extracted?group=123:-1001", "member-tree?group=123:-1001&user=bad"]) {
      statuses.push((await fetch(`${url}/api/${route}`, { headers: { cookie } })).status);
    }
    expect(statuses).toEqual([200, 200, 400]);
    expect(await sandbox.exists(".bot/groups/m1001/memory.sqlite")).toBe(false);
  });
  it("rejects a changed bulk selection before queueing and accepts a matching set in another order", async () => {
    const { url, login, write, sandbox, data } = await serverFixture();
    await write(".bot/account-archive/456/groups/m1001/group.json", { chatId: -1001, title: "Nhóm thử" });
    await write(".bot/maintenance/action-worker.json", { version: 2, at: new Date().toISOString(), supportedActions: ["extract_domains"] });
    const { cookie } = await login();
    const post = (targets: unknown) => fetch(url + "/api/action", {
      method: "POST", headers: { cookie, origin: url }, body: JSON.stringify({ all: true, action: "extract_domains", targets })
    });
    for (const targets of [null, [], ["123:-1001"], ["123:-1001", "123:-1001"], ["123:-1001", "456:-1002"]]) {
      expect((await post(targets)).status).toBe(409);
    }
    expect(await sandbox.exists(".bot/maintenance/action-requests.jsonl")).toBe(false);
    const ok = await post(["456:-1001", "123:-1001"]);
    expect(ok.status).toBe(202);
    expect((await ok.json() as { results: unknown[] }).results).toMatchObject([
      { group: "123:-1001", status: "queued" }, { group: "456:-1001", status: "queued" }
    ]);
    const status = await data.bulkStatus();
    expect(status.groups.map(group => group.jobs.length)).toEqual([1, 1]);
  });

  it("returns only recent authorized senders before reading the complete member page", async () => {
    const { url, login, write, base, sandbox } = await serverFixture();
    const endpoint = url + "/api/members?group=123:-1001";
    expect((await fetch(endpoint + "&preview=1")).status).toBe(401);
    const headers = { cookie: (await login()).cookie };
    const get = (query: string) => fetch(endpoint + query, { headers }).then(r => r.json());
    const save = (id: number, sender: string, protectedMedia = false) => write(base + "/messages/" + id + "/current.json", {
      message: { messageId: id, chatId: -1001, senderId: sender, date: "2026-12-16", media: { protected: protectedMedia } }
    });
    await save(1, "6");
    expect(await get("&preview=1")).toEqual(await get(""));
    for (let first = 2; first <= 65; first += 8) {
      await Promise.all(Array.from({ length: 8 }, (_, i) => save(first+i, "7")));
    }
    await save(66, "8", true);
    await save(67, "9");
    await write(base + "/messages/67/deleted.json", {});
    await save(68, "10");
    const memory = new GroupMemoryDb(sandbox);
    try { await memory.setMemberOptOut(-1001, 10, "Private", true); }
    finally { memory.closeAll(); }
    const paths = vi.spyOn(sandbox, "resolveSafePath");
    expect(await get("&preview=1")).toMatchObject({ preview: true, limited: true, scanned: 64, next: null,
      items: [{ userId: 7, archive: { count: 61, messageId: 65 } }] });
    expect(paths.mock.calls.filter(([file]) => /\/messages\/[1-4]\//.test(file))).toEqual([]);
    expect(await get("&preview=1&after=7")).toMatchObject({ preview: true, items: [] });
    const complete = await get("");
    expect(complete).not.toHaveProperty("preview");
    expect(complete).toMatchObject({ limited: false, scanned: 68, next: null,
      items: [{ userId: 6 }, { userId: 7, archive: { count: 64 } }, { userId: 123 }] });
    await write(base + "/group.json", { chatId: -1001, title: "Protected", protected: true });
    expect(await get("&preview=1")).toMatchObject({ scanned: 0, items: [{ userId: 123 }] });
  }, 15000);

  it.each(["list", "tree", "branch"])("interrupts the member %s read before the next archive batch", async read => {
    const { data, base, write, sandbox } = await fixture();
    for (let id=1; id<=20; id++) await write(base + "/messages/" + id + "/current.json", {
      message: { chatId: -1001, messageId: id, senderId: "7", date: "2026-12-16" }
    });
    // Use the account owner for the branch case so the first read is not a membership scan.
    const controller = new AbortController();
    const resolve = sandbox.resolveSafePath.bind(sandbox);
    const paths = vi.spyOn(sandbox, "resolveSafePath").mockImplementation(async relative => {
      if (relative.endsWith("/current.json")) controller.abort();
      return resolve(relative);
    });
    const result = read === "list" ? data.members("123:-1001", 0, { signal: controller.signal })
      : data.memberTree("123:-1001", read === "tree" ? 7 : 123, controller.signal);
    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    const bodies = paths.mock.calls.filter(([file]) => file.endsWith("/current.json"));
    expect(bodies.length).toBeGreaterThan(0);
    expect(bodies.length).toBeLessThanOrEqual(16);
  });

  it("establishes sessions for direct local browser navigation without a launch token", async () => {
    const { url } = await serverFixture();
    const navigate = (headers: Record<string, string>) => new Promise<http.IncomingHttpHeaders>((resolve, reject) => {
      http.get(url, { headers }, response => { response.resume(); resolve(response.headers); }).on("error", reject);
    });
    for (let browser = 0; browser < 2; browser++) {
      const page = await navigate({ "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none" });
      const cookie = page["set-cookie"]?.[0]?.split(";")[0] ?? "";
      expect(cookie).toMatch(/^admin_session=/);
      expect((await fetch(`${url}/api/overview`, { headers: { cookie } })).status).toBe(200);
    }
    for (const headers of [
      { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "cross-site" },
      { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image", "sec-fetch-site": "cross-site" },
    ]) expect((await navigate(headers))["set-cookie"]).toBeUndefined();
  });

  it("rejects random ports and never falls back when the configured port is occupied", async () => {
    const { sandbox, url } = await serverFixture();
    await expect(startAdminConsole(sandbox, {}, { port: 0 })).rejects.toThrow("random port 0");
    await expect(startAdminConsole(sandbox, {}, { port: Number(new URL(url).port) }))
      .rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(await sandbox.exists(".bot/maintenance/admin-console-session.json")).toBe(false);
    expect((await fetch(url)).status).toBe(200);
  });

  it("requires a one-time launch session and denies reuse", async () => {
    const { url, login } = await serverFixture();
    expect((await fetch(`${url}/api/overview`)).status).toBe(401);
    const { response, cookie } = await login();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");
    expect(response.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Strict");
    expect((await fetch(`${url}/api/overview`, { headers: { cookie } })).status).toBe(200);
    expect((await login()).response.status).toBe(401);
  });

  it("rejects foreign hosts, origins and mutation methods", async () => {
    const { url, login } = await serverFixture();
    const { cookie } = await login();
    const foreignHost = await new Promise<number | undefined>((resolve, reject) => {
      http.get(`${url}/api/config`, { headers: { cookie, host: "foreign.invalid" } }, response => {
        response.resume(); resolve(response.statusCode);
      }).on("error", reject);
    });
    const requests = [
      { headers: { cookie, origin: "https://foreign.invalid" } },
      { headers: { cookie }, method: "POST" },
    ];
    const statuses = [foreignHost];
    for (const init of requests) statuses.push((await fetch(`${url}/api/config`, init)).status);
    expect(statuses).toEqual([421, 403, 405]);
  });

  it("fails closed for invalid launch links, cursor values and absent assets", async () => {
    const { url, login } = await serverFixture();
    expect((await fetch(`${url}/bootstrap/${encodeURIComponent("é".repeat(64))}`)).status).toBe(401);
    const { cookie } = await login();
    expect((await fetch(`${url}/api/messages?group=123:-1001&before=bad`, { headers: { cookie } })).status).toBe(400);
    expect((await fetch(`${url}/.env.docker`, { headers: { cookie } })).status).toBe(404);
    const page = await fetch(url);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(page.headers.get("cache-control")).toBe("no-store");
  });
});

describe("owner console data adapters", () => {
  it("prefers an owner-selected image and rechecks membership, opt-out and deleted sources", async () => {
    const { data, sandbox, base, write } = await fixture();
    const memory = new GroupMemoryDb(sandbox);
    await memory.recordInteraction({ chatId: -1001, userId: 7, speaker: "Member", kind: "qa", question: "hello member", answer: "hello" });
    const id = `1-${"a".repeat(24)}`;
    await write(`${base}/media-jobs/${id}.json`, { id, chatId: -1001, messageId: 1, status: "saved", media: { kind: "photo", mimeType: "image/png" } });
    await sandbox.makeDir(`${base}/media`);
    const body = Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]);
    await fs.writeFile(await sandbox.resolveSafePath(`${base}/media/${id}.bin`), body);
    await expect(data.setMemberAvatar("123:-1001", 8, id)).rejects.toMatchObject({ status: 404 });
    expect(await data.setMemberAvatar("123:-1001", 7, id)).toEqual({ source: "owner-confirmed", userId: 7 });
    expect(await data.avatar("123:-1001", 7)).toEqual({ source: "owner-confirmed", mime: "image/png", body });
    await memory.setMemberOptOut(-1001, 7, "Member", true);
    await expect(data.avatar("123:-1001", 7)).rejects.toMatchObject({ status: 404 });
    await memory.setMemberOptOut(-1001, 7, "Member", false); memory.closeAll();
    await write(`${base}/messages/1/deleted.json`, { at: "2026-12-15" });
    await expect(data.avatar("123:-1001", 7)).rejects.toMatchObject({ status: 404 });
  });
  it("reads actual cognitive links and member profiles while excluding opted-out members", async () => {
    const { data, root, sandbox } = await fixture();
    const memory = new GroupMemoryDb(sandbox);
    await memory.recordInteraction({ chatId: -1001, userId: 7, speaker: "Member 7", kind: "qa", question: "checkpoint archive", answer: "Durable checkpoint" });
    memory.closeAll();
    const file = path.join(root, ".bot/groups/m1001/memory.sqlite");
    const db = new DatabaseSync(file); initCognitiveTables(db);
    const insert = db.prepare(`INSERT INTO cognitive_assets (id,asset_type,domain,problem_archetype,title,core_mechanism,search_text,created_by,created_at,updated_at)
      VALUES (?,'principle','software','resume',?,'Persist before advancing','checkpoint','test','2026-12-15','2026-12-15')`);
    insert.run("a", "Checkpoint"); insert.run("b", "Resume");
    db.prepare("INSERT INTO cognitive_links VALUES (?,?,?,?,?)").run("a", "b", "supports", "Durable progress", "2026-12-15");
    const profile = { communicationStyle: { tone: "concise", habits: [] }, interests: ["software"], stats: {} };
    const member = db.prepare("INSERT INTO member_insights (user_id,display_name,opt_out,profile_json,total_analyzed,last_analyzed_at,updated_at) VALUES (?,?,?,?,?,?,?)");
    member.run(7, "Member 7", 0, JSON.stringify(profile), 10, "2026-12-15", "2026-12-15");
    member.run(8, "Hidden member", 1, JSON.stringify(profile), 20, "2026-12-15", "2026-12-15"); db.close();
    const before = await fs.readFile(file);
    expect(await data.knowledge("123:-1001")).toMatchObject({ counts: { assets: 2, links: 1 }, links: [{ from_id: "a", to_id: "b", relation: "supports" }] });
    expect(await data.members("123:-1001")).toMatchObject({ items: [{ userId: 7, totalAnalyzed: 10, profile },
      { userId: 123, totalAnalyzed: 0, profile: null, accountOwner: true }], next: null });
    expect(await fs.readFile(file)).toEqual(before);
  });

  it("denies disabled and non-allowlisted scopes across all content readers", async () => {
    const { data } = await fixture({ DISABLED_GROUP_IDS: "-1001", ALLOWED_GROUP_IDS: "-1001,-1002" });
    const reads = [data.messages("123:-1001", 999, ""), data.media("123:-1001", ""),
      data.retrieval("123:-1001", "query"), data.knowledge("123:-1001"), data.preview("123:-1001", "x"),
      data.messages("123:-1003", 999, "")];
    const outcomes = await Promise.allSettled(reads);
    expect(outcomes.map(r => r.status === "rejected" ? r.reason.status : 200)).toEqual([403, 403, 403, 403, 403, 403]);
    expect(await data.overview()).toMatchObject({ groups: [], excluded: [{ chatId: -1001 }] });
  });

  it("rejects arbitrary scope paths and canonical junction escapes", async () => {
    const { root, sandbox, data } = await fixture();
    await expect(data.messages("../../outside", 999, "")).rejects.toMatchObject({ status: 400 });
    const outside = await fixture();
    await fs.symlink(outside.root, path.join(root, ".bot/account-archive/123/groups/m1002"), "junction");
    await expect(data.messages("123:-1002", 999, "")).rejects.toThrow();
    expect(await sandbox.exists(".bot/account-archive/123/groups/m1001")).toBe(true);
  });

  it("paginates archive messages and exposes versions and deletion markers", async () => {
    const { data, write, base } = await fixture();
    for (let id = 1; id <= 27; id++) await write(`${base}/messages/${id}/current.json`, {
      message: { chatId: -1001, messageId: id, text: id === 27 ? "<b>Nội dung nguyên văn</b>" : `tin ${id}`,
        date: "2026-12-15T08:00:00.000Z", outgoing: false }, analysis: { words: 3 },
    });
    await write(`${base}/messages/27/versions/${"a".repeat(64)}.json`, {});
    await write(`${base}/messages/27/deleted.json`, { observedAt: "2026-12-15" });
    const first = await data.messages("123:-1001", Number.MAX_SAFE_INTEGER, "");
    expect(first.items.map(item => item.id)).toEqual(Array.from({ length: 25 }, (_, i) => 27 - i));
    expect(first.items[0]).toMatchObject({ text: "<b>Nội dung nguyên văn</b>", revisions: 1, deleted: true });
    const second = await data.messages("123:-1001", first.next!, "");
    expect({ ids: second.items.map(item => item.id), next: second.next }).toEqual({ ids: [2, 1], next: null });
    expect((await data.messages("123:-1001", 999, "NGUYÊN VĂN")).items.map(item => item.id)).toEqual([27]);
  });

  it("bounds a sparse search and permits continuing past the scanned window", async () => {
    const { data, sandbox, base, write } = await fixture();
    for (let id = 1; id <= 201; id++) await fs.mkdir(await sandbox.resolveSafePath(`${base}/messages/${id}`), { recursive: true });
    await write(`${base}/messages/1/current.json`, { message: { text: "target", date: "2026-12-15" } });
    const page = await data.messages("123:-1001", 999, "target");
    expect(page).toEqual({ items: [], next: 2, scanned: 200, bounded: true });
    expect((await data.messages("123:-1001", page.next!, "target")).items.map(item => item.id)).toEqual([1]);
  });

  it("paginates media and previews only recognized image bytes", async () => {
    const { data, base, write, sandbox } = await fixture();
    const id = `1-${"a".repeat(24)}`;
    for (let n = 1; n <= 31; n++) await write(`${base}/media-jobs/${n}-${"a".repeat(24)}.json`, {
      id: `${n}-${"a".repeat(24)}`, chatId: -1001, messageId: n, status: "saved",
      media: { kind: "photo", mimeType: "image/png", fileName: "image.png" },
    });
    await fs.mkdir(await sandbox.resolveSafePath(`${base}/media`));
    const file = await sandbox.resolveSafePath(`${base}/media/${id}.bin`);
    await fs.writeFile(file, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]));
    expect(await data.preview("123:-1001", id)).toEqual({ path: file, mime: "image/png", bytes: 12 });
    const page = await data.media("123:-1001", "");
    expect(page.items).toHaveLength(30);
    const last = await data.media("123:-1001", page.next!);
    expect(last.items).toHaveLength(1);
    expect(new Set([...page.items, ...last.items].map(item => item.id)).size).toBe(31);
    await fs.writeFile(file, "ordinary document content");
    await expect(data.preview("123:-1001", id)).rejects.toMatchObject({ status: 415 });
    await expect(data.preview("123:-1001", "../outside")).rejects.toMatchObject({ status: 400 });
  });

  it("returns only allowlisted non-secret configuration", async () => {
    const { data } = await fixture({ ACCOUNT_ARCHIVE_ENABLED: "true", TELEGRAM_BOT_TOKEN: "test-secret",
      TELEGRAM_SESSION: "test-session", OPENAI_API_KEY: "test-key" });
    const result = data.configuration();
    expect(result).toMatchObject({ readOnly: true, credentialsVisible: false, values: { ACCOUNT_ARCHIVE_ENABLED: "true" } });
    expect(JSON.stringify(result)).not.toMatch(/test-secret|test-session|test-key/);
  });

  it("lists the two archive accounts separately, hides duplicate bot groups and respects scope rules", async () => {
    const { data, write, sandbox } = await fixture({ DISABLED_GROUP_IDS: "-1003", ALLOWED_GROUP_IDS: "-1001,-1002,-1003,-1004,-1005" });
    await write(".bot/account-archive/456/groups/m1001/group.json", { chatId: -1001, title: "Bản khác", protected: true });
    await write(".bot/groups/m1001/PROFILE.json", { name: "Trùng" });
    await write(".bot/groups/m1002/PROFILE.json", { groupTitle: "Từ hồ sơ" });
    await write(".bot/groups/m1003/PROFILE.json", { title: "Bị chặn" });
    await write(".bot/groups/m1004/PROFILE.json", {});
    await fs.writeFile(await sandbox.resolveSafePath(".bot/groups/m1004/RULES.md"), "# (Nhóm Từ quy tắc)\n");
    await write(".bot/groups/m1005/PROFILE.json", {});
    await fs.writeFile(await sandbox.resolveSafePath(".bot/groups/m1005/PROFILE.json"), "invalid-json");
    await write(".bot/groups/m1006/PROFILE.json", { title: "Ngoài phạm vi" });
    const directory = await data.groupDirectory();
    expect(directory.groups.map(g => [g.key, g.title]).sort()).toEqual([
      ["123:-1001", "Nhóm thử"], ["456:-1001", "Bản khác"], ["bot:-1002", "Từ hồ sơ"], ["bot:-1004", "Từ quy tắc"]
    ]);
    expect(directory.issues.map(issue => issue.key)).toEqual(["bot:-1005"]);
    expect((await data.chatGroups()).groups.some(g => g.key === "456:-1001")).toBe(false);
    const snapshot = await data.overview() as { groups: { key:string }[] };
    expect(snapshot.groups.map(g => g.key).sort()).toEqual(directory.groups.map(g => g.key).sort());
  });

  it("reads each action ledger once per bulk refresh with the same per-account history as a direct request", async () => {
    const { data, sandbox, write } = await fixture();
    await write(".bot/account-archive/456/groups/m1001/group.json", { chatId: -1001, title: "Bản khác" });
    await write(".bot/maintenance/action-worker.json", { version: 2, at: new Date().toISOString(), activeJob: "21" });
    const record = (id: number, account: string) => ({
      id: String(id), group: account + ":-1001", account, chatId: -1001, action: "index_rag", startedAt: "2026-12-01T10:00:00Z"
    });
    const requests = Array.from({ length: 22 }, (_, i) => record(i, "123")).concat(record(22, "456"));
    const writeLog = async (name: string, rows: unknown[]) => fs.writeFile(
      await sandbox.resolveSafePath(".bot/maintenance/action-" + name + ".jsonl"),
      rows.map(row => JSON.stringify(row) + "\n").join("")
    );
    await writeLog("requests", requests);
    await writeLog("results", requests.slice(0, 21).map(({ id }) => ({ id, version: 2, status: "completed" })));
    const expected = await Promise.all(["123:-1001", "456:-1001"].map(key => data.actionStatus(key)));
    await data.overview();
    const reads = vi.spyOn(sandbox, "resolveSafePath");
    const batch = await data.bulkStatus();
    const ledgerReads = reads.mock.calls.map(([file]) => file).filter(file => file.includes("/action-"));
    expect(ledgerReads.sort()).toEqual(["requests.jsonl", "results.jsonl", "worker.json"].map(file => ".bot/maintenance/action-" + file));
    expect(batch.groups.map(({ jobs, history }) => ({ jobs: [...jobs, ...history] }))).toEqual(expected);
    expect(batch.groups.map(({ jobs, history }) => [jobs.map(j => [j.id, j.phase]), history.length])).toEqual([
      [[["21", "active"]], 19], [[["22", "queued"]], 0]
    ]);
    await writeLog("requests", [...requests, record(23, "456")]);
    expect((await data.bulkStatus()).groups[1]?.jobs.map(job => job.id)).toEqual(["23", "22"]);
    reads.mockClear();
    await expect(data.bulkStatus(AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).not.toHaveBeenCalled();
  });

  it("reads ranked progress without opening message bodies, media jobs or indexes", async () => {
    const { data, url, login, write, sandbox } = await serverFixture();
    await write(".bot/account-archive/456/groups/m1001/group.json", { title: "Nhóm thử", chatId: -1001 });
    await write(".bot/account-archive/456/groups/m1001/messages/14/current.json", { message: { date: "2026-12-16" } });
    const { cookie } = await login();
    const overview = vi.spyOn(data, "overview");
    const reads = vi.spyOn(sandbox, "resolveSafePath");
    const response = await fetch(url + "/api/bulk-status?compact=1", { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ limited: false, issues: [], groups: [
      { key: "456:-1001", messages: 1, jobs: [], history: [] },
      { key: "123:-1001", messages: 0, jobs: [], history: [] }
    ] });
    expect(overview).not.toHaveBeenCalled();
    expect(reads.mock.calls.map(([file]) => file).filter(file => /current\.json|media-jobs|\.sqlite|archive-rag/.test(file))).toEqual([]);
  });

  it("rechecks confirmed scopes during the overview cache window and refreshes after a conflict", async () => {
    const { data, write, sandbox } = await fixture();
    await data.overview();
    await write(".bot/account-archive/456/groups/m1001/group.json", { title: "Nhóm mới", chatId: -1001 });
    await expect(data.triggerBulk("index_rag", ["123:-1001"])).rejects.toMatchObject({ status: 409 });
    expect(await sandbox.exists(".bot/maintenance/action-requests.jsonl")).toBe(false);
    expect(await data.overview()).toMatchObject({ groups: [{ key: "123:-1001" }, { key: "456:-1001" }] });
  });

  it("rejects invalid or changed confirmed targets before a cold media scan", async () => {
    const { data, write, sandbox } = await fixture();
    await write(".bot/account-archive/456/groups/m1001/group.json", { title: "Nhóm mới", chatId: -1001 });
    const overview = vi.spyOn(data, "overview");
    const paths = vi.spyOn(sandbox, "resolveSafePath");
    const queue = vi.spyOn(data, "triggerAction");
    for (const targets of [[], null, ["123:-1001", "123:-1001"], ["123:-1001"], ["123:-1001", "456:-1002"]]) {
      await expect(data.triggerBulk("index_rag", targets)).rejects.toMatchObject({ status: 409 });
    }
    expect(overview).not.toHaveBeenCalled();
    expect(paths.mock.calls.filter(([file]) => /media-jobs|current\.json|\.sqlite/.test(file))).toEqual([]);
    expect(queue).not.toHaveBeenCalled();
  });

  it("checks again when a new group arrives while computing the overview", async () => {
    const { data, write } = await fixture();
    const queue = vi.spyOn(data, "triggerAction");
    const snapshot = data.overview.bind(data);
    vi.spyOn(data, "overview").mockImplementationOnce(async () => {
      const result = await snapshot();
      await write(".bot/account-archive/456/groups/m1001/group.json", { title: "Nhóm mới", chatId: -1001 });
      return result;
    });
    await expect(data.triggerBulk("index_rag", ["123:-1001"])).rejects.toMatchObject({ status: 409 });
    expect(queue).not.toHaveBeenCalled();
    expect(await data.overview()).toMatchObject({ groups: [{ key: "123:-1001" }, { key: "456:-1001" }] });
  });

  it("does not queue on partial media data and immediately retries after recovery", async () => {
    const { data, base, sandbox, write } = await fixture();
    const queue = vi.spyOn(data, "triggerAction");
    const media = base + "/media-jobs/1-" + "c".repeat(24) + ".json";
    await write(media, {});
    await fs.writeFile(await sandbox.resolveSafePath(media), "invalid");
    await expect(data.triggerBulk("index_rag", ["123:-1001"])).rejects.toMatchObject({ status: 409 });
    expect(queue).not.toHaveBeenCalled();
    await write(media, { status: "saved", bytes: 23 });
    expect(await data.overview()).toMatchObject({ groups: [{ key: "123:-1001", mediaBytes: 23 }], issues: [] });
  });

  it("keeps all owner groups, limits chat and queues only the selected 100 highest-count groups", async () => {
    const { data, write } = await fixture();
    for (let start = 1002; start <= 1101; start += 10) {
      await Promise.all(Array.from({ length: 10 }, (_, offset) => {
        const id = start + offset;
        return write(".bot/account-archive/123/groups/m" + id + "/group.json", { title: "Group " + id, chatId: -id });
      }));
    }
    expect((await data.groupDirectory()).groups).toHaveLength(101);
    const picker = await data.chatGroups();
    expect([picker.groups.length, picker.omitted]).toEqual([100, 1]);
    await write(".bot/account-archive/123/groups/m1101/messages/1/current.json", { message: { date: "2026-12-16" } });
    const groups = (await data.groupDirectory()).groups;
    groups.unshift(groups.pop()!);
    vi.spyOn(data, "overview").mockResolvedValue({ groups, issues: [] });
    const queue = vi.spyOn(data, "triggerAction").mockImplementation(async (group, action) => ({
      id: group, group, action, label: "Test", status: "queued", startedAt: "2026-12-16", detail: "Test"
    }));
    await expect(data.triggerBulk("index_rag", groups.slice(1).map(g => g.key))).rejects.toMatchObject({ status: 409 });
    expect(queue).not.toHaveBeenCalled();
    const selected = groups.slice(0, 100).map(g => g.key);
    const result = await data.triggerBulk("index_rag", [...selected].reverse());
    expect([result.limited, result.results.map(item => item.group)]).toEqual([true, selected]);
    expect(queue.mock.calls.map(([key]) => key)).toEqual(selected);
    queue.mockClear();
    await write(".bot/account-archive/123/groups/m1100/messages/2/current.json", { message: { date: "2026-12-16" } });
    await expect(data.triggerBulk("index_rag", selected)).rejects.toMatchObject({ status: 409 });
    expect(queue).not.toHaveBeenCalled();
  }, 15000);

  it("keeps the owner directory usable if one group's statistics are unreadable", async () => {
    const { data, write, sandbox, base } = await fixture();
    const file = base + "/media-jobs/1-" + "b".repeat(24) + ".json";
    await write(file, {});
    await fs.writeFile(await sandbox.resolveSafePath(file), "broken");
    await write(".bot/groups/m1002/PROFILE.json", { name: "Bot" });
    expect((await data.groupDirectory()).groups.map(g => g.key)).toEqual(["123:-1001", "bot:-1002"]);
    expect(await data.overview()).toMatchObject({ groups: [{ key: "bot:-1002" }], issues: [{ key: "123:-1001" }] });
  });

  it("keeps media totals, bytes and message ordering across read batches", async () => {
    const { data, write, base } = await fixture();
    await write(".bot/groups/m1002/PROFILE.json", { name: "Bot" });
    const states = ["saved", "pending", "deferred", "unavailable"];
    for (let i = 1; i <= 20; i++) {
      await write(base + "/media-jobs/" + i + "-" + "a".repeat(24) + ".json", { status: states[i % 4], bytes: i });
    }
    const latest = "2026-12-15T00:00:00Z";
    await write(base + "/messages/9/current.json", { message: { date: "2026-12-14T00:00:00Z" } });
    await write(base + "/messages/10/current.json", { message: { date: latest } });
    expect(await data.overview()).toMatchObject({
      groups: [{ key: "123:-1001", messages: 2, latestAt: latest, mediaLimited: false, mediaBytes: 60,
        media: { saved: 5, pending: 5, deferred: 5, unavailable: 5 } }, { key: "bot:-1002", messages: 0 }],
      issues: []
    });
  });

  it("isolates an unreadable group without hiding healthy groups", async () => {
    const { data, sandbox, write } = await fixture();
    await write(".bot/account-archive/123/groups/m1002/group.json", {});
    await fs.writeFile(await sandbox.resolveSafePath(".bot/account-archive/123/groups/m1002/group.json"), "broken-json");
    expect(await data.overview()).toMatchObject({ groups: [{ key: "123:-1001" }], issues: [{ key: "123:-1002" }] });
  });

  it("retrieves existing group RAG without schema, data or learning-counter writes", async () => {
    const { data, root, sandbox } = await fixture();
    const memory = new GroupMemoryDb(sandbox);
    await memory.addKnowledgeItems(-1001, [{ topic: "Archive", questionPattern: "checkpoint archive",
      distilledAnswer: "Checkpoint giữ tiến độ thu thập.", keywords: ["checkpoint"], sourceUserId: 1, confidence: 0.9 }]);
    memory.closeAll();
    const file = path.join(root, ".bot/groups/m1001/memory.sqlite");
    const db = new DatabaseSync(file);
    initCognitiveTables(db);
    db.exec(`INSERT INTO cognitive_assets (id,asset_type,domain,problem_archetype,title,core_mechanism,search_text,created_by,created_at,updated_at)
      VALUES ('fixture','principle','software','resume','Checkpoint','Persist before advancing','checkpoint','test','2026-12-15','2026-12-15')`);
    db.close();
    const before = await fs.readFile(file);
    const result = await data.retrieval("123:-1001", "checkpoint archive");
    expect(result).toMatchObject({ available: true, mode: "lexical" });
    expect(result.hits.some(hit => hit.text.includes("tiến độ"))).toBe(true);
    expect(await data.knowledge("123:-1001")).toMatchObject({ items: [{ id: "fixture", retrieved_count: 0, applied_count: 0 }] });
    expect(await fs.readFile(file)).toEqual(before);
    const other = await fixture();
    expect(await other.data.retrieval("123:-1001", "checkpoint")).toMatchObject({ available: false, hits: [] });
    expect(await other.sandbox.exists(".bot/groups/m1001/memory.sqlite")).toBe(false);
  });
});
