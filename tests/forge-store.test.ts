import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ForgeToolStore } from "../src/forge/forge-store.js";

test("ForgeToolStore: CRUD, test-before-activate guard, versioning & rollback", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-os-forge-"));
  const store = new ForgeToolStore(tmp);
  try {
    const formulaV1 = {
      mode: "formula_pipeline",
      steps: [{ output: "margin", expr: "(revenue - cost) / revenue" }],
      primaryOutput: "margin",
      testCases: [{ name: "basic", input: { revenue: 100, cost: 60 }, expected: 0.4, tolerance: 0.001 }],
    };

    const created = store.saveTool({
      id: "margin_calc",
      name: "Tính biên lợi nhuận",
      description: "Công thức tính biên lợi nhuận gộp",
      tier: "dsl",
      scope: "global",
      reasoningMd: "Dùng để chuẩn hóa cách tính margin cho mọi báo cáo.",
      payloadJson: JSON.stringify(formulaV1),
      createdBy: "owner",
    });

    assert.equal(created.version, 1);
    assert.equal(created.status, "draft");

    // Cannot activate before passing tests
    assert.throws(() => store.setStatus("margin_calc", "active"), /100% PASS/);

    // Run tests -> passes and marks tested
    const tested = store.runTests("margin_calc");
    assert.equal(tested.report.passed, 1);
    assert.equal(tested.report.total, 1);
    assert.equal(tested.tool.status, "tested");

    // Activate now succeeds
    const active = store.setStatus("margin_calc", "active");
    assert.equal(active.status, "active");

    // Save v2 (changes formula and resets to draft)
    const formulaV2 = {
      ...formulaV1,
      steps: [{ output: "margin", expr: "(revenue - cost) * 100 / revenue" }],
      testCases: [{ name: "pct", input: { revenue: 100, cost: 60 }, expected: 40, tolerance: 0.001 }],
    };
    const v2 = store.saveTool({
      id: "margin_calc",
      name: "Tính biên lợi nhuận (%)",
      description: "Đổi sang đơn vị phần trăm",
      payloadJson: JSON.stringify(formulaV2),
    });
    assert.equal(v2.version, 2);
    assert.equal(v2.status, "draft");
    assert.equal(store.listVersions("margin_calc").length, 2);

    // Rollback to v1 creates v3 with v1 payload
    const rolled = store.rollback("margin_calc", 1);
    assert.equal(rolled.version, 3);
    assert.ok(rolled.payloadJson.includes("(revenue - cost) / revenue"));
  } finally {
    store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
