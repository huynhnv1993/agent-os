import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CodexCliPool } from "../src/ai/codex-cli-pool.js";

const FAKE_CODEX = `
import fs from "node:fs";
const args = process.argv.slice(3);
const logFile = process.argv[2];
const outIdx = args.indexOf("-o");
const outFile = outIdx >= 0 ? args[outIdx + 1] : "";
let prompt = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => { prompt += c; });
process.stdin.on("end", () => {
  fs.appendFileSync(logFile, JSON.stringify({ args, cwd: process.cwd(), hasBridgeToken: Boolean(process.env.AGY_BRIDGE_TOKEN) }) + "\\n");
  if (prompt === "hang") return;
  if (prompt === "fail") {
    process.stderr.write('ERROR: {"type":"error","status":400,"error":{"message":"model_not_found"}}\\n');
    process.exit(1);
  }
  console.log("NOISY BANNER HEADER");
  if (outFile) fs.writeFileSync(outFile, "CLEAN:" + prompt, "utf8");
});
`;

let dir = "";
let log = "";
const pools: CodexCliPool[] = [];

function createPool(options: { timeoutMs?: number; maxConcurrent?: number } = {}): CodexCliPool {
  const pool = new CodexCliPool({
    bin: process.execPath,
    binArgs: [path.join(dir, "fake-codex.mjs"), log],
    ...options,
  });
  pools.push(pool);
  return pool;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-pool-test-"));
  log = path.join(dir, "calls.jsonl");
  fs.writeFileSync(path.join(dir, "fake-codex.mjs"), FAKE_CODEX, "utf8");
});

afterEach(() => {
  while (pools.length) pools.pop()?.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("CodexCliPool", () => {
  it("uses lean isolated flags and returns clean output from -o file", async () => {
    const prev = process.env.AGY_BRIDGE_TOKEN;
    process.env.AGY_BRIDGE_TOKEN = "super-secret-token";
    try {
      const pool = createPool();
      const res = await pool.generate("hello world", "gpt-6-astra");
      expect(res.text).toBe("CLEAN:hello world");
      const entry = JSON.parse(fs.readFileSync(log, "utf8").trim()) as { args: string[]; cwd: string; hasBridgeToken: boolean };
      expect(entry.args).toContain("--ignore-user-config");
      expect(entry.args).toContain("--ignore-rules");
      expect(entry.args).toContain("--ephemeral");
      expect(entry.args).toContain("--skip-git-repo-check");
      expect(entry.args).toContain("-m");
      expect(entry.args).toContain("gpt-6-astra");
      expect(entry.hasBridgeToken).toBe(false);
      expect(entry.cwd).not.toBe(process.cwd());
    } finally {
      if (prev === undefined) delete process.env.AGY_BRIDGE_TOKEN;
      else process.env.AGY_BRIDGE_TOKEN = prev;
    }
  });

  it("omits -m when model is 'default'", async () => {
    const pool = createPool();
    const res = await pool.generate("ping", "default");
    expect(res.text).toBe("CLEAN:ping");
    const entry = JSON.parse(fs.readFileSync(log, "utf8").trim()) as { args: string[] };
    expect(entry.args).not.toContain("-m");
  });

  it("surfaces Codex API errors cleanly", async () => {
    const pool = createPool();
    await expect(pool.generate("fail")).rejects.toThrow(/model_not_found/);
  });

  it("enforces timeout on hung invocations", async () => {
    const pool = createPool({ timeoutMs: 250 });
    await expect(pool.generate("hang")).rejects.toThrow(/timed out/i);
  });

  it("rejects immediately when aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const pool = createPool();
    await expect(pool.generate("hello", undefined, ac.signal)).rejects.toThrow(/aborted/i);
  });
});
