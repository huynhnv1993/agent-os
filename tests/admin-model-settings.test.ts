import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsoleData } from "../src/admin/console-data.js";
import { createConsoleServer } from "../src/admin/console-server.js";
import { ModelSettings } from "../src/admin/model-settings.js";
import { ModelSettingsStore } from "../src/admin/model-settings-store.js";
import { LiveModelProvider } from "../src/ai/live-model-provider.js";
import { GEMINI_API_BASE } from "../src/ai/model-http.js";
import * as transport from "../src/security/pinned-http.js";
import * as validation from "../src/security/safe-fetch.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { registerChatControlCommands } from "../src/telegram/chat-control-commands.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});

async function listen(server: http.Server) {
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No listener");
  cleanup.push(() => new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${addr.port}`;
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-model-test-"));
  cleanup.push(async () => {
    if (path.dirname(root) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("cucsuc-model-test-")) throw new Error("Bad fixture");
    await fs.rm(root, { recursive: true, force: true });
  });
  const calls: Array<{ path: string; auth: string; data: Record<string, any> }> = [];
  const remote = await listen(http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = req.url!;
    const auth = String(req.headers.authorization ?? req.headers["x-goog-api-key"]);
    if (req.method === "GET") {
      calls.push({ path: url, auth, data: {} });
      if (url.startsWith("/unlisted/")) { res.writeHead(404).end(); return; }
      if (url.startsWith("/echo/")) { res.end(JSON.stringify({ data: [{ id: auth.replace(/^Bearer /, "") }] })); return; }
      res.end(JSON.stringify(url.includes("/gemini/")
        ? { models: [null, { name: 17 }, { name: "models/misleading", supportedGenerationMethods: "generateContent" },
          { name: "models/echo", supportedGenerationMethods: ["generateContent"] },
          { name: "models/embedding", supportedGenerationMethods: ["embedContent"] }, { name: "models/echo" }] }
        : { data: [null, { id: 42 }, { id: "team/fast" }, { id: "<invalid>" }, { id: " chat " }, { id: "chat" }] }));
      return;
    }
    if (!chunks.length) { res.writeHead(400).end(); return; }
    const data = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ path: url, auth, data });
    if (url.startsWith("/reject/")) { res.writeHead(401).end(auth); return; }
    if (url.startsWith("/redirect/")) { res.writeHead(307, { Location: "/target" }).end(); return; }
    if (url.startsWith("/empty/")) { res.writeHead(200).end("{}"); return; }
    if (url.startsWith("/html/")) { res.writeHead(200).end("<html>Private</html>"); return; }
    if (url.startsWith("/tools/")) { res.writeHead(200).end(JSON.stringify({ choices: [{ message: { tool_calls: [{function:{name:"add_memory"}}] } }] })); return; }
    const payload = url.endsWith(":generateContent")
      ? { candidates: [{ content: { parts: [{ thought: true, text: "hidden" }, { text: "Gemini OK" }] } }] }
      : { choices: [{ message: { content: "OpenAI OK" } }] };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(payload));
  }));
  const sandbox = new SandboxFs(root);
  await sandbox.ensureRoot();
  const store = new ModelSettingsStore(sandbox);
  const config = { aiCliProvider: "openai-compatible", aiCliModel: "override-at-boot", openaiChatModel: "utility",
    openaiBaseUrl: remote + "/startup", openaiApiKey: "synthetic-startup-key", geminiApiKey: "synthetic-google-key",
    aiCliTimeoutMs: 3000, imageGenProvider: "pollinations" } as const;
  const newRuntime = async () => {
    const startup = { baseUrl: config.openaiBaseUrl, apiKey: config.openaiApiKey, model: config.openaiChatModel };
    const live = new LiveModelProvider({ provider: config.aiCliProvider, model: config.aiCliModel, timeoutMs: 3000, workingDir: root,
      primaryChat: startup, failoverChat: { ...startup, enabled: true } });
    const settings = new ModelSettings(config, live, store, new AuditLogger(sandbox));
    await settings.restore();
    return { settings, live };
  };
  const { settings, live } = await newRuntime();
  const data = new ConsoleData(sandbox, { OPENAI_API_KEY: config.openaiApiKey, GEMINI_API_KEY: config.geminiApiKey });
  const { server, bootstrap } = createConsoleServer(data, path.resolve("src/admin/web"),
    { generate: (prompt, opts) => live.generateReadOnly(prompt, opts.context) }, undefined, settings);
  const admin = await listen(server);
  const login = await fetch(admin + "/bootstrap/" + bootstrap, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
  const headers = { origin: admin, cookie, "content-type": "application/json" };
  const get = async () => (await (await fetch(admin + "/api/config", { headers })).json()).model;
  const post = async (params: Record<string, unknown>, status = 200) => {
    const res = await fetch(admin + "/api/config/model", { method: "POST", headers,
      body: JSON.stringify({ revision: settings.view().revision, ...params }) });
    expect(res.status).toBe(status);
    const body = await res.text();
    expect(body).not.toMatch(/synthetic-.*-key|hidden|Private/);
    return JSON.parse(body);
  };
  const draft = { provider: "gemini-proxy", model: "models/new-model", baseUrl: remote + "/gemini/v1beta", apiKey: "synthetic-proxy-key" };
  const activate = async (input: Record<string, unknown> = draft) => {
    const { receipt } = await post({ action: "test", draft: input });
    return (await post({ action: "apply", receipt })).settings;
  };
  return { settings, live, store, sandbox, remote, newRuntime, get, post, activate, headers, admin, calls, draft };
}

describe("owner model settings", () => {
  it("selects Google directly, limits the environment key to Google and preserves an entered replacement", async () => {
    const { post, get, activate, live, newRuntime, calls } = await fixture();
    vi.spyOn(validation, "resolveSafePublicUrl").mockImplementation(async url => ({
      url: new URL(url), addresses: [{ address: "192.0.2.1" }],
    }));
    const httpRequest = vi.spyOn(transport, "requestPinnedUrl").mockImplementation(async (_url, options) =>
      Response.json(options.postJson === undefined ? { models: [{ name: "models/text-preview" }] }
        : { candidates: [{ content: { parts: [{ text: "OK" }] } }] }));
    const google = { provider: "gemini-api", baseUrl: GEMINI_API_BASE };
    expect((await get()).profiles).toContainEqual({ ...google, keySource: "environment", model: "" });
    await post({ action: "list", draft: { ...google, provider: "gemini-proxy" } }, 400);
    await post({ action: "list", draft: { ...google, baseUrl: GEMINI_API_BASE + "/alternative" } }, 400);
    expect(httpRequest).not.toHaveBeenCalled();
    expect(await post({ action: "list", draft: google })).toEqual({ models: ["text-preview"] });
    const selected = await activate({ ...google, model: "models/text-preview" });
    expect(live.primaryModel).toEqual(selected.active);
    expect(selected.active).toEqual({ provider: "gemini-api", model: "text-preview" });
    await live.generate("test");
    expect(httpRequest.mock.calls.map(([url, request]) => [url, request.headers["x-goog-api-key"]])).toEqual([
      [GEMINI_API_BASE + "/models?pageSize=1000", "synthetic-google-key"],
      [GEMINI_API_BASE + "/models/text-preview:generateContent", "synthetic-google-key"],
      [GEMINI_API_BASE + "/models/text-preview:generateContent", "synthetic-google-key"],
    ]);
    await activate({ ...google, model: "replacement", apiKey: "synthetic-new-key" });
    const restored = await newRuntime();
    expect(restored.settings.view().profiles).toContainEqual({ ...google, keySource: "saved", model: "replacement" });
    await restored.live.generate("after restart");
    expect(httpRequest.mock.calls.at(-1)?.[1].headers["x-goog-api-key"]).toBe("synthetic-new-key");
    expect(calls).toHaveLength(0);
  });

  it("reports the running provider and model to the owner after switching and restoring", async () => {
    const { live, activate, post, calls } = await fixture();
    const commands = new Map<string, (ctx: unknown) => Promise<void>>();
    const replies: string[] = [];
    registerChatControlCommands({
      command: (name: string, handler: (ctx: unknown) => Promise<void>) => commands.set(name, handler),
    } as never, {
      config: { botWakeName: "fixture", aiCliModel: "override-at-boot" },
      aiProvider: live,
      imageGenerator: { providerName: "test", modelName: "paint" },
      mediaLibrary: { getStats: async () => ({ stickers: 0, gifs: 0, memes: 0, packs: [] }) },
      sandbox: { rootDir: "fixture" },
      resolveRoleOrNotify: async () => "owner",
      isGroupChat: () => false, isAdminOrOwner: () => true,
      buildConversationTitle: () => "test", getDisplayName: () => "fixture",
      sendLongReply: async (_ctx: unknown, text: string) => { replies.push(text); },
    } as never);
    const status = async () => {
      await commands.get("status")!({ chat: { id: 1, type: "private" }, me: { username: "fixture" } });
      return replies.at(-1)!;
    };
    expect(await status()).toContain("openai-compatible (override-at-boot)");
    await activate();
    const active = await status();
    expect(active).toContain("gemini-proxy (new-model)");
    expect(active).not.toMatch(/override-at-boot|http:|synthetic-/);
    await post({ action: "reset" });
    expect(await status()).toContain("openai-compatible (override-at-boot)");
    expect(calls).toHaveLength(1);
  });

  it("discovers model IDs on request using the right protocol without activating anything", async () => {
    const { get, post, calls, remote, draft } = await fixture();
    const start = await get();
    const openai = { provider: "openai-compatible", baseUrl: remote + "/startup" };
    expect(await post({ action: "list", draft: openai })).toEqual({ models: ["chat", "team/fast"] });
    expect(calls.at(-1)).toEqual({ path: "/startup/models", auth: "Bearer synthetic-startup-key", data: {} });
    const gemini = { provider: draft.provider, baseUrl: draft.baseUrl, apiKey: draft.apiKey };
    expect(await post({ action: "list", draft: gemini })).toEqual({ models: ["echo"] });
    expect(calls.at(-1)).toEqual({ path: "/gemini/v1beta/models?pageSize=1000", auth: draft.apiKey, data: {} });
    await post({ action: "list", draft: { ...openai, baseUrl: remote + "/other" } }, 400);
    for (const name of ["echo", "unlisted"]) {
      await post({ action: "list", draft: { ...openai, baseUrl: remote + "/" + name, apiKey: draft.apiKey } }, 502);
    }
    expect(await get()).toEqual(start);
  });

  it("serializes conflicting updates and refuses to replay an applied receipt", async () => {
    const { post, draft, settings, store } = await fixture();
    const { receipt } = await post({ action: "test", draft });
    const pending = Promise.withResolvers<void>();
    vi.spyOn(store, "save").mockReturnValueOnce(pending.promise);
    const signal = new AbortController().signal;
    const revision = settings.view().revision;
    const first = settings.mutate({ action: "apply", revision, receipt }, signal);
    await expect(settings.mutate({ action: "reset", revision }, signal)).rejects.toMatchObject({ status: 409 });
    pending.resolve();
    await first;
    await post({ action: "apply", receipt }, 409);
    expect(settings.view().active?.provider).toBe("gemini-proxy");
  });

  it("tests without changing routing, applies across tiers and read-only chat, then restores group routing", async () => {
    const { get, post, live, calls, draft, newRuntime, sandbox } = await fixture();
    const first = await get();
    expect(first.active).toEqual({ provider: "openai-compatible", model: "override-at-boot" });
    expect(JSON.stringify(first)).not.toContain("synthetic-");
    const tested = await post({ action: "test", draft });
    expect(await get()).toEqual(first);
    expect(calls).toEqual([{ path: "/gemini/v1beta/models/new-model:generateContent", auth: draft.apiKey,
      data: { contents: [{ role: "user", parts: [{ text: "Reply with the word OK only." }] }] } }]);
    expect(await sandbox.exists(".bot/model-settings/settings.enc")).toBe(false);
    await post({ action: "apply", receipt: randomUUID() }, 409);
    await post({ action: "apply", receipt: tested.receipt, draft }, 400);
    const { settings } = await post({ action: "apply", receipt: tested.receipt });
    expect(settings.active).toEqual({ provider: "gemini-proxy", model: "new-model" });
    await post({ action: "reset", revision: first.revision }, 409);
    expect(live.hasFailoverProvider).toBe(false);
    for (const tier of ["fast", "balanced", "reasoning"] as const) {
      expect(await live.generate("task", { tier, preferProvider: "proxy" })).toMatchObject({ provider: "gemini-api", text: "Gemini OK" });
    }
    await live.generateReadOnly("abc", { phase: "initial", messages: [{ role: "user", content: "abc" }], allowedActions: ["add_memory"] });
    expect(calls.at(-1)?.data).toEqual({ contents: [{ role: "user", parts: [{ text: "abc" }] }] });
    const restored = await newRuntime();
    expect(restored.settings.view().active).toEqual(settings.active);
    expect((await restored.live.generate("after restart")).text).toBe("Gemini OK");
    expect(calls.every(c => c.auth === draft.apiKey)).toBe(true);
    const saved = await fs.readFile(await sandbox.resolveSafePath(".bot/model-settings/settings.enc"));
    expect(saved.includes(draft.apiKey)).toBe(false);
    const audit = await sandbox.readTextFile(".bot/audit.jsonl");
    expect(audit).toContain("model:apply");
    expect(audit).not.toMatch(/synthetic-|http:|new-model/);
    await post({ action: "reset" });
    expect((await newRuntime()).settings.view().source).toBe("startup");
    expect(live.hasFailoverProvider).toBe(true);
    await live.generate("task", { preferProvider: "proxy" });
    expect(calls.at(-1)).toMatchObject({ path: "/startup/chat/completions", data: { model: "utility" } });
  });

  it("keeps a started turn on its original route and reuses saved keys only for the same protocol and endpoint", async () => {
    const { draft, post, activate, remote, live, calls } = await fixture();
    const gate = Promise.withResolvers<void>();
    const ongoing = live.withCurrentRoute(async () => { await gate.promise; return live.generate("in-progress"); });
    await activate();
    gate.resolve();
    expect((await ongoing).text).toBe("OpenAI OK");
    const changed = { provider: draft.provider, baseUrl: draft.baseUrl + "/", model: "different" };
    await activate(changed);
    expect(calls.at(-1)).toMatchObject({ auth: draft.apiKey, path: "/gemini/v1beta/models/different:generateContent" });
    const before = calls.length;
    for (const invalid of [
      { ...changed, provider: "openai-compatible" }, { ...changed, baseUrl: remote + "/other" },
      { ...changed, provider: "gemini-api", apiKey: draft.apiKey }, { ...changed, provider: "agy" },
      { ...draft, baseUrl: "http://example.invalid/v1" }, { ...draft, baseUrl: "https://example.invalid/?key=blocked" },
      { ...draft, baseUrl: "https://name:pass@example.invalid/v1" }, { ...draft, baseUrl: "file:///local" },
      { ...draft, baseUrl: remote + "/../unsafe" }, { ...draft, model: "x/../admin" }, { ...draft, command: "invalid" },
    ]) await post({ action: "test", draft: invalid }, 400);
    expect(calls).toHaveLength(before);
    await activate({ provider: "openai-compatible", model: "team/model:latest", baseUrl: remote + "/startup" });
    expect(calls.at(-1)).toMatchObject({ auth: "Bearer synthetic-startup-key", data: { model: "team/model:latest" } });
    await activate(changed);
    expect(calls.at(-1)?.auth).toBe(draft.apiKey);
  });

  it("refuses failed, redirected, malformed and tool-only probes, and keeps previous settings on disk errors", async () => {
    const { draft, settings, remote, post, store, calls } = await fixture();
    for (const name of ["reject", "redirect", "empty", "html", "tools"]) {
      await post({ action: "test", draft: { ...draft, provider: "openai-compatible", baseUrl: remote + "/" + name } }, 502);
    }
    expect(calls).toHaveLength(5);
    const tested = await post({ action: "test", draft });
    vi.spyOn(store, "save").mockRejectedValueOnce(new Error("synthetic-private-key"));
    await post({ action: "apply", receipt: tested.receipt }, 500);
    expect(settings.view().source).toBe("startup");
    const originalTime = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(originalTime + 301_000);
    await post({ action: "apply", receipt: tested.receipt }, 409);
  });

  it("blocks inference on corrupt state until the owner explicitly resets", async () => {
    const { activate, sandbox, newRuntime } = await fixture();
    await activate();
    const target = await sandbox.resolveSafePath(".bot/model-settings/settings.enc");
    const data = await fs.readFile(target);
    data[13] ^= 1;
    await fs.writeFile(target, data);
    const { settings, live } = await newRuntime();
    expect(settings.view()).toMatchObject({ source: "error", active: null });
    await expect(live.generate("must not leave")).rejects.toThrow("Cấu hình model");
    await settings.mutate({ revision: settings.view().revision, action: "reset" }, new AbortController().signal);
    expect((await live.generate("restored")).text).toBe("OpenAI OK");
  });

  it.each([["key", 7], ["key", 32769], ["settings.enc", 32769]] as const)(
    "can reset a damaged %s (%i bytes), save a new route and reload it", async (file, size) => {
      const { activate, sandbox, newRuntime, draft } = await fixture();
      await activate();
      await fs.writeFile(await sandbox.resolveSafePath(".bot/model-settings/" + file), Buffer.alloc(size));
      const { settings } = await newRuntime();
      expect(settings.view().source).toBe("error");
      const change = (fields: Record<string, unknown>) =>
        settings.mutate({ revision: settings.view().revision, ...fields }, new AbortController().signal);
      await change({ action: "reset" });
      expect((await newRuntime()).settings.view().source).toBe("startup");
      const probe = await change({ action: "test", draft: { ...draft, model: "after-reset" } });
      if (!("receipt" in probe)) throw new Error("Expected test receipt");
      await change({ action: "apply", receipt: probe.receipt });
      const restored = await newRuntime();
      expect(restored.live.primaryModel).toEqual({ provider: "gemini-proxy", model: "after-reset" });
    },
  );

  it("requires the owner session, same-origin JSON POST and bounded input", async () => {
    const { admin, headers, calls } = await fixture();
    for (const [status, init] of [
      [401, { headers: { ...headers, cookie: "" } }],
      [403, { headers: { ...headers, origin: "" } }],
      [403, { headers: { ...headers, origin: "https://other.invalid" } }],
      [400, { headers: { ...headers, "content-type": "text/plain" } }],
      [405, { method: "GET", headers }],
      [413, { headers, body: "a".repeat(9000) }],
    ] as const) {
      const result = await fetch(admin + "/api/config/model", { method: "POST", ...init });
      expect(result.status).toBe(status);
    }
    expect(calls).toHaveLength(0);
  });
});
