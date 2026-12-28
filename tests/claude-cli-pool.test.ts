import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaudeCliPool } from "../src/ai/claude-cli-pool.js";

// Fake CLI: remembers every prompt it has seen, like a real stream-json session does.
const FAKE_CLI = `
import fs from "node:fs";
import readline from "node:readline";
fs.appendFileSync(process.argv[2], JSON.stringify(process.argv.slice(3)) + "\\n");
fs.writeFileSync(process.argv[2] + ".env", JSON.stringify({ cwd: process.cwd(), env: process.env }));
const seen = [];
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const prompt = JSON.parse(line).message.content;
  seen.push(prompt);
  if (prompt === "crash") { process.stderr.write("boom", () => process.exit(3)); return; }
  if (prompt === "hang") return;
  if (prompt === "fail") return send({ type: "result", subtype: "success", is_error: true, result: "Please run /login" });
  setTimeout(() => send({ type: "result", subtype: "success", is_error: false, result: process.pid + "|" + seen.join(",") }), 50);
});
`;

let dir: string;
let log: string;
const pools: ClaudeCliPool[] = [];

function createPool(options: { timeoutMs?: number; maxConcurrent?: number } = {}): ClaudeCliPool {
  const pool = new ClaudeCliPool({
    bin: process.execPath,
    binArgs: [path.join(dir, "fake.mjs"), log],
    ...options,
  });
  pools.push(pool);
  return pool;
}

const starts = (): string[][] =>
  fs.existsSync(log)
    ? fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[])
    : [];

async function waitForStarts(count: number): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (starts().length < count && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  expect(starts()).toHaveLength(count);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-pool-"));
  log = path.join(dir, "starts.log");
  fs.writeFileSync(path.join(dir, "fake.mjs"), FAKE_CLI);
});

afterEach(() => {
  for (const pool of pools.splice(0)) pool.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("ClaudeCliPool", { timeout: 30_000 }, () => {
  it("never carries one request's conversation into the next", async () => {
    const pool = createPool();
    const [pidA, seenA] = (await pool.generate("secret-a", "sonnet")).text.split("|");
    const [pidB, seenB] = (await pool.generate("b", "sonnet")).text.split("|");
    expect(seenA).toBe("secret-a");
    expect(seenB).toBe("b");
    expect(pidB).not.toBe(pidA);
  });

  it("serves the next request from the process it prepared", async () => {
    const pool = createPool();
    await pool.generate("a", "sonnet");
    await waitForStarts(2);
    await pool.generate("b", "sonnet");
    await waitForStarts(3); // the spare answered "b"; only its replacement is new
  });

  it("starts the requested model instead of using a spare for another one", async () => {
    const pool = createPool();
    await pool.generate("a", "sonnet");
    await waitForStarts(2);
    await pool.generate("b", "opus");
    await waitForStarts(4);
    expect(starts().map((args) => args.at(-1))).toEqual(["sonnet", "sonnet", "opus", "opus"]);
  });

  it("starts the CLI without personal settings, MCP servers or tools", async () => {
    await createPool().generate("a", "sonnet");
    const args = starts()[0] ?? [];
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("");
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toContain("--strict-mcp-config");
  });

  it("blocks @file expansion and keeps the bridge's secrets and folder away from the CLI", async () => {
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "secret");
    vi.stubEnv("AGY_BRIDGE_TOKEN", "secret");
    try {
      await createPool().generate("a", "sonnet");
    } finally {
      vi.unstubAllEnvs();
    }
    const args = starts()[0] ?? [];
    expect(JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}")).toEqual({ permissions: { deny: ["Read"] } });
    const child = JSON.parse(fs.readFileSync(`${log}.env`, "utf8")) as { cwd: string; env: Record<string, string> };
    expect(child.env.CLAUDE_CODE_DISABLE_ATTACHMENTS).toBe("1");
    expect(child.env.TELEGRAM_BOT_TOKEN).toBeUndefined();
    expect(child.env.AGY_BRIDGE_TOKEN).toBeUndefined();
    expect(child.cwd).not.toBe(process.cwd());
  });

  it("frees the slot when a running or queued request is aborted", async () => {
    const pool = createPool({ maxConcurrent: 1 });
    const running = new AbortController();
    const queued = new AbortController();
    const first = expect(pool.generate("hang", undefined, running.signal)).rejects.toThrow("stopped");
    const second = expect(pool.generate("queued", undefined, queued.signal)).rejects.toThrow();
    const third = pool.generate("ok");
    await waitForStarts(1);
    queued.abort();
    await second;
    running.abort();
    await first;
    expect((await third).text).toContain("|ok");
  });

  it("reports crashes, CLI errors and timeouts, then keeps working", async () => {
    const pool = createPool();
    await expect(pool.generate("crash")).rejects.toThrow("boom");
    await expect(pool.generate("fail")).rejects.toThrow("Please run /login");
    await expect(createPool({ timeoutMs: 300 }).generate("hang")).rejects.toThrow("timed out");
    expect((await pool.generate("ok")).text).toContain("|ok");
  });

  it("limits concurrent processes and still answers every request", async () => {
    const pool = createPool({ maxConcurrent: 2 });
    const out = await Promise.all(["1", "2", "3", "4", "5"].map((p) => pool.generate(p)));
    expect(out.map((r) => r.text.split("|")[1])).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("rejects running requests when closed", async () => {
    const pool = createPool();
    const pending = expect(pool.generate("hang")).rejects.toThrow("stopped");
    await waitForStarts(1);
    pool.close();
    await pending;
    await expect(pool.generate("later")).rejects.toThrow("closed");
  });
});
