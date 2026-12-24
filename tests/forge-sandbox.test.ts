import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runInSandbox } from "../src/forge/sandbox-runner.js";
import { ForgeToolStore } from "../src/forge/forge-store.js";

test("sandbox blocks system keywords & enforces timeout", async () => {
  const blockedEnv = await runInSandbox("function run() { return process.env; }", {});
  assert.equal(blockedEnv.ok, false);

  const blockedImport = await runInSandbox("function run() { return require('node:fs'); }", {});
  assert.equal(blockedImport.ok, false);

  const timedOut = await runInSandbox("function run() { while (true) {} }", {}, { timeoutMs: 400 });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timedOut, true);
});

test("ForgeToolStore sandbox tier: test-before-activate, owner approve & executeTool", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-sandbox-"));
  const store = new ForgeToolStore(tmp);
  try {
    const bundle = {
      code: "function run(input) { return Number(input.a) * 2 + Number(input.b); }",
      testCases: [
        { name: "t1", input: { a: 5, b: 3 }, expected: 13 },
        { name: "t2", input: { a: 10, b: -4 }, expected: 16 },
      ],
    };

    const draft = store.saveTool({
      id: "calc_double_plus",
      name: "Tính 2a + b",
      description: "Công cụ sandbox mẫu",
      tier: "sandbox",
      scope: "global",
      reasoningMd: "Hàm thuần kiểm chứng Tool Forge Pha 2.",
      payloadJson: JSON.stringify(bundle),
      createdBy: "owner",
    });
    assert.equal(draft.status, "draft");

    // Non-owner cannot approve
    await assert.rejects(() => store.approveToolByOwner("calc_double_plus", false), /Bot Owner/);

    // Owner approves -> runs tests automatically, passes 2/2, activates
    const approved = await store.approveToolByOwner("calc_double_plus", true);
    assert.equal(approved.tool.status, "active");
    assert.equal(approved.report?.passed, 2);

    // Execute active tool
    const exec = await store.executeTool("calc_double_plus", { a: 7, b: 1 });
    assert.equal(exec.output, 15);
  } finally {
    store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
