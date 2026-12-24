import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AgyCliProvider } from "../src/ai/agy-provider.js";

const tmpDirs: string[] = [];

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    await fs
      .rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
      .catch(() => undefined);
  }
});

async function createFakeAcpScript(dir: string, delayMs: number): Promise<string> {
  const scriptPath = path.join(dir, "fake-acp.mjs");
  const script = `
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
let seq = 0;
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    seq += 1;
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "sess-" + process.pid + "-" + seq } });
  } else if (msg.method === "session/set_model" || msg.method === "session/load") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    const text = msg.params?.prompt?.[0]?.text ?? "";
    const sid = msg.params?.sessionId;
    const tStart = Date.now();
    setTimeout(() => {
      const tEnd = Date.now();
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: sid,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: {
              type: "text",
              text: "PID=" + process.pid + " START=" + tStart + " END=" + tEnd + " ECHO=" + text,
            },
          },
        },
      });
      send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
    }, ${delayMs});
  }
});
`;
  await fs.writeFile(scriptPath, script, "utf8");
  return scriptPath;
}

describe("AgyCliProvider multi-group concurrency", () => {
  it("runs two different chat groups concurrently in separate ACP worker processes without waiting on each other", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-agy-pool-"));
    tmpDirs.push(dir);
    const scriptPath = await createFakeAcpScript(dir, 450);
    const sessionStorePath = path.join(dir, "agy-sessions.json");

    const provider = new AgyCliProvider({
      binOverride: process.execPath,
      spawnArgsOverride: [scriptPath],
      workingDir: dir,
      timeoutMs: 10_000,
      sessionStorePath,
      maxConcurrentWorkers: 4,
    });

    try {
      await provider.warmup();
      expect(provider.getActiveWorkerCount()).toBe(1);

      // Warm up both group lanes first, then fire concurrent turns to verify true overlapping execution
      const [warmA, warmB] = await Promise.all([
        provider.generate("init A", "chat:-1001", "Group A"),
        provider.generate("init B", "chat:-1002", "Group B"),
      ]);
      expect(provider.getActiveWorkerCount()).toBe(2);

      const [resA, resB] = await Promise.all([
        provider.generate("hello from group A", "chat:-1001", "Group A"),
        provider.generate("hello from group B", "chat:-1002", "Group B"),
      ]);

      const pidA = resA.text.match(/PID=(\d+)/)?.[1];
      const pidB = resB.text.match(/PID=(\d+)/)?.[1];
      const startA = Number(resA.text.match(/START=(\d+)/)?.[1]);
      const endA = Number(resA.text.match(/END=(\d+)/)?.[1]);
      const startB = Number(resB.text.match(/START=(\d+)/)?.[1]);
      const endB = Number(resB.text.match(/END=(\d+)/)?.[1]);

      expect(pidA).toBeTruthy();
      expect(pidB).toBeTruthy();
      expect(pidA).not.toBe(pidB);
      expect(resA.conversationId).toBe(warmA.conversationId);
      expect(resB.conversationId).toBe(warmB.conversationId);
      expect(resA.conversationId).not.toBe(resB.conversationId);
      // Deterministic proof of true parallel overlap (B started before A finished, and A started before B finished)
      expect(startB).toBeLessThan(endA);
      expect(startA).toBeLessThan(endB);
    } finally {
      provider.close();
    }
  });

  it("evicts idle LRU worker cleanly when maxConcurrentWorkers cap is reached", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-agy-lru-"));
    tmpDirs.push(dir);
    const scriptPath = await createFakeAcpScript(dir, 50);

    const provider = new AgyCliProvider({
      binOverride: process.execPath,
      spawnArgsOverride: [scriptPath],
      workingDir: dir,
      timeoutMs: 10_000,
      maxConcurrentWorkers: 2,
    });

    try {
      await provider.generate("g1", "chat:-1");
      await provider.generate("g2", "chat:-2");
      expect(provider.getActiveWorkerCount()).toBe(2);

      // 3rd group evicts the idle LRU worker so worker count stays capped at 2
      const res3 = await provider.generate("g3", "chat:-3");
      expect(res3.text).toContain("ECHO=g3");
      expect(provider.getActiveWorkerCount()).toBe(2);
    } finally {
      provider.close();
    }
  });

  it("recycles stale idle worker cleanly and retries once automatically on hung worker timeout", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cuc-suc-agy-recover-"));
    tmpDirs.push(dir);

    // 1. Test stale idle worker recycle -> fresh PID spawned after maxWorkerIdleMs
    const fastScript = await createFakeAcpScript(dir, 20);
    const idleProvider = new AgyCliProvider({
      binOverride: process.execPath,
      spawnArgsOverride: [fastScript],
      workingDir: dir,
      timeoutMs: 10_000,
      maxWorkerIdleMs: 60,
    });
    try {
      const r1 = await idleProvider.generate("turn1", "chat:-900");
      const pid1 = r1.text.match(/PID=(\d+)/)?.[1];
      await new Promise((r) => setTimeout(r, 90));
      const r2 = await idleProvider.generate("turn2", "chat:-900");
      const pid2 = r2.text.match(/PID=(\d+)/)?.[1];
      expect(pid1).toBeTruthy();
      expect(pid2).toBeTruthy();
      expect(pid2).not.toBe(pid1);
    } finally {
      idleProvider.close();
    }

    // 2. Test automatic 1-time transparent recovery when first worker hangs & times out
    const markerFile = path.join(dir, "hung-once.flag");
    const flakyScript = path.join(dir, "flaky-acp.mjs");
    await fs.writeFile(
      flakyScript,
      `
import fs from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  else if (msg.method === "session/new") send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s-" + process.pid } });
  else if (msg.method === "session/set_model" || msg.method === "session/load") send({ jsonrpc: "2.0", id: msg.id, result: {} });
  else if (msg.method === "session/prompt") {
    if (!fs.existsSync(${JSON.stringify(markerFile)})) {
      fs.writeFileSync(${JSON.stringify(markerFile)}, "hung", "utf8");
      // Simulate hung overnight socket: never respond on first worker
      return;
    }
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: msg.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "RECOVERED_OK" } } },
    });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});
`,
      "utf8",
    );

    const recoverProvider = new AgyCliProvider({
      binOverride: process.execPath,
      spawnArgsOverride: [flakyScript],
      workingDir: dir,
      timeoutMs: 700,
    });
    try {
      const recovered = await recoverProvider.generate("wake up!", "chat:-901");
      expect(recovered.text).toBe("RECOVERED_OK");
    } finally {
      recoverProvider.close();
    }
  });
});
