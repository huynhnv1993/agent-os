import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { AnalyticsEngineDb } from "../src/storage/analytics-engine-db.js";
import { DynamicDomainRegistry } from "../src/storage/domain-registry.js";
import { CollectorPluginRegistry, validateObservationByManifest } from "../src/tools/collector-plugins.js";
import { handleAnalyticsAction, type AnalyticsAction } from "../src/telegram/actions/analytics-actions.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "../src/telegram/actions/types.js";

describe("Observation evidence and entity-specific evaluation", () => {
  const chatId = -100;
  const date = "2026-12-14";
  let temp: string;
  let memoryDb: GroupMemoryDb;
  let analyticsDb: AnalyticsEngineDb;
  let registry: DynamicDomainRegistry;
  let plugins: CollectorPluginRegistry;
  let deps: ActionHandlerDeps;
  let manifest: ReturnType<DynamicDomainRegistry["registerDomain"]>;
  const ctx = { chatId, userId: 42, role: "owner", displayName: "Fixture", isGroupChat: true } as ActionExecutionContext;

  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-evidence-"));
    const sandbox = new SandboxFs(temp);
    await sandbox.ensureRoot();
    memoryDb = new GroupMemoryDb(sandbox);
    analyticsDb = new AnalyticsEngineDb(memoryDb);
    registry = new DynamicDomainRegistry(sandbox, memoryDb);
    plugins = new CollectorPluginRegistry();
    manifest = registry.registerDomain(chatId, {
      domainId: "signal_lab", title: "Synthetic signal", description: "Fixture",
      scope: "group_private", domainClass: "signal_driven", computeMode: "numeric_series",
      evaluatorMode: "numeric_error", collectorPlugin: "manual", createdBy: "Fixture",
      metricSchema: { requiredFields: ["value"], numericFields: ["value"], positiveFields: ["value"], primaryNumericField: "value" },
    });
    deps = { sandbox, analyticsDb, domainRegistry: registry, collectorPlugins: plugins, audit: { log: vi.fn(async () => {}) } } as unknown as ActionHandlerDeps;
  });
  afterEach(async () => {
    registry.closeAll();
    memoryDb.closeAll();
    if (path.dirname(path.resolve(temp)) !== path.resolve(os.tmpdir()) || !path.basename(temp).startsWith("cucsuc-evidence-")) throw new Error("Unexpected cleanup path");
    await fs.rm(temp, { recursive: true, force: true });
  });
  async function run(action: AnalyticsAction, override = deps) {
    const state: ActionMutableState = { lines: [], observations: [], isAdmin: true };
    await handleAnalyticsAction(action, ctx, override, state);
    return state;
  }
  function prediction(entityKey: string) {
    return analyticsDb.recordPrediction(chatId, {
      domain: manifest.domainId, entityKey, targetDate: date,
      authorUserId: 42, authorName: "Fixture", prediction: { targetValue: 100 },
    });
  }

  it.each(["legacy", "private", "shared"])("updates source and metrics together in %s storage", backend => {
    const target = backend === "shared" ? registry.registerDomain(chatId, {
      domainId: "shared_lab", title: "Shared synthetic", description: "Fixture", scope: "shared", createdBy: "Fixture",
    }) : manifest;
    const input = { entityKey: "alpha", obsDate: date, metrics: { value: 100 }, sourceUrl: "https://source.test/old", validated: true };
    const save = (value: typeof input | Omit<typeof input, "sourceUrl">) => backend === "legacy"
      ? analyticsDb.upsertObservation(chatId, { domain: target.domainId, ...value })
      : registry.upsertObservation(chatId, target, value);
    const first = save(input);
    const updated = save({ entityKey: "alpha", obsDate: date, metrics: { value: 120 }, validated: true });
    expect(updated).toMatchObject({ id: first.id, metrics: { value: 120 }, sourceUrl: undefined });
    expect(save({ ...input, metrics: { value: 130 }, sourceUrl: "https://source.test/new" }))
      .toMatchObject({ id: first.id, metrics: { value: 130 }, sourceUrl: "https://source.test/new" });
  });

  it.each([false, true])("clears stale provenance through ingest and evaluation (legacy=%s)", async legacy => {
    const effective = legacy ? { ...deps, domainRegistry: undefined } : deps;
    const domain = legacy ? "stock_vn" : manifest.domainId;
    await run({ type: "ingest_observation", domain, entityKey: "alpha", obsDate: date, metrics: { value: 100, close: 100 }, sourceUrl: "https://source.test/old" }, effective);
    await run({ type: "evaluate_predictions", domain, entityKey: "alpha", targetDate: date, actualMetrics: { value: 120, close: 120 } }, effective);
    const rows = legacy ? analyticsDb.getSeries(chatId, domain, "alpha", 10) : registry.getSeries(chatId, manifest, "alpha", 10);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sourceUrl: undefined, validated: true });
    expect(rows[0]!.metrics.value).toBe(120);
  });

  it("filters the ledger before applying its limit and does not score another entity", async () => {
    const selected = prediction("alpha");
    for (let i = 0; i < 35; i++) prediction("beta");
    expect(analyticsDb.listPredictions(chatId, { domain: manifest.domainId, entityKey: " ALPHA ", limit: 1 })).toEqual([selected]);
    await run({ type: "evaluate_predictions", domain: manifest.domainId, entityKey: "alpha", targetDate: date, actualMetrics: { value: 100 } });
    expect(analyticsDb.listPredictions(chatId, { domain: manifest.domainId, entityKey: "alpha" })[0])
      .toMatchObject({ id: selected.id, status: "evaluated", actualOutcome: { value: 100 } });
    expect(analyticsDb.listPredictions(chatId, { entityKey: "beta", status: "pending", limit: 100 })).toHaveLength(35);
  });

  it("does not score unvalidated stored observations", async () => {
    const pending = prediction("alpha");
    registry.upsertObservation(chatId, manifest, { entityKey: "alpha", obsDate: date, metrics: { value: 100 }, validated: false });
    const state = await run({ type: "evaluate_predictions", domain: manifest.domainId, entityKey: "alpha", targetDate: date });
    expect(state.observations[0]?.output).toContain("Chưa có dữ liệu");
    expect(analyticsDb.listPredictions(chatId, { status: "pending" })).toEqual([pending]);
  });

  it("keeps analysis evidence validated and limited to the requested entity", async () => {
    prediction("beta");
    registry.upsertObservation(chatId, manifest, { entityKey: "alpha", obsDate: date, metrics: { value: 999 }, validated: false });
    const state = await run({ type: "analyze_domain", domain: manifest.domainId, entityKey: "alpha" });
    expect(state.observations[0]?.output).toContain("Số kỳ dữ liệu chuẩn đã lưu: 0");
    expect(state.observations[0]?.output).not.toContain("999");
    expect(state.observations[0]?.output).not.toContain("SỔ DỰ ĐOÁN");
  });

  it("validates and counts each backfill day once", async () => {
    registry.registerDomain(chatId, { ...manifest, collectorPlugin: "fixture" });
    const row = { obsDate: date, metrics: { value: "100" }, sourceUrl: "https://source.test/daily" };
    plugins.register({ pluginId: "fixture", description: "Fixture", backfill: async () => ({ observations: [row, row], sourceLabel: "fixture" }) });
    const state = await run({ type: "analyze_domain", domain: manifest.domainId, entityKey: "alpha" });
    expect(registry.getSeries(chatId, manifest, "alpha", 10)).toHaveLength(1);
    expect(state.observations[0]?.output).toContain("Vừa đồng bộ mới +1 kỳ");
    expect(registry.getSeries(chatId, manifest, "alpha", 10)[0]).toMatchObject({ metrics: { value: 100 }, validated: true });
  });

  it("does not admit malformed collector backfill as validated evidence", async () => {
    registry.registerDomain(chatId, { ...manifest, collectorPlugin: "fixture" });
    plugins.register({ pluginId: "fixture", description: "Fixture", backfill: async () => ({
      observations: [{ obsDate: date, metrics: { value: "bad" }, sourceUrl: "https://source.test/daily" }], sourceLabel: "fixture",
    }) });
    const state = await run({ type: "analyze_domain", domain: manifest.domainId, entityKey: "alpha" });
    expect(registry.getSeries(chatId, manifest, "alpha", 10)).toEqual([]);
    expect(state.observations[0]?.output).not.toContain("Vừa đồng bộ mới");
  });

  it.each([
    { obsDate: "2026-12-13", metrics: { value: 100 } },
    { obsDate: date, metrics: { value: "bad" } },
    { obsDate: date, metrics: {} },
  ])("validates collector date and metrics before persistence or scoring: %j", async fetched => {
    const pending = prediction("alpha");
    plugins.register({ pluginId: "manual", description: "Fixture", backfill: async () => ({ observations: [], sourceLabel: "fixture" }), fetchSingleDate: async () => ({ ...fetched, sourceUrl: "https://source.test/daily" }) });
    await expect(run({ type: "evaluate_predictions", domain: manifest.domainId, entityKey: "alpha", targetDate: date })).rejects.toThrow();
    expect(registry.getSeries(chatId, manifest, "alpha", 10)).toEqual([]);
    expect(analyticsDb.listPredictions(chatId, { status: "pending" })).toEqual([pending]);
  });

  it("accepts a valid collector result with its source and scores the matching entity", async () => {
    prediction("alpha");
    plugins.register({ pluginId: "manual", description: "Fixture", backfill: async () => ({ observations: [], sourceLabel: "fixture" }), fetchSingleDate: async () => ({ obsDate: date, metrics: { value: "100" }, sourceUrl: "https://source.test/daily" }) });
    await run({ type: "evaluate_predictions", domain: manifest.domainId, entityKey: "alpha", targetDate: date });
    expect(registry.getSeries(chatId, manifest, "alpha", 10)[0]).toMatchObject({ metrics: { value: 100 }, sourceUrl: "https://source.test/daily", validated: true });
    expect(analyticsDb.listPredictions(chatId, { status: "evaluated" })).toHaveLength(1);
  });

  it.each(["2026-02-29", "2026-04-31", "2026-13-01"])("rejects impossible calendar date %s", invalidDate => {
    expect(() => validateObservationByManifest(manifest, invalidDate, { value: 100 })).toThrow();
    expect(validateObservationByManifest(manifest, "2024-02-29", { value: "100" })).toEqual({ value: 100 });
  });

  it.each([true, false, "", " ", [], [1], {}, null])("does not coerce nonnumeric evidence %j into a measurement", value => {
    expect(() => validateObservationByManifest(manifest, date, { value })).toThrow();
    expect(() => validateObservationByManifest(manifest, date, { close: value })).toThrow();
  });
});
