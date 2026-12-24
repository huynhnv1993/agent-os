import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { aiActionSchema, requiresExplicitUserIntent, type AiAction } from "../src/ai/action-schema.js";
import { authorizeExplicitActions } from "../src/ai/action-authorization.js";
import { discoverTools, formatToolCatalog } from "../src/ai/tool-discovery.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { AnalyticsEngineDb } from "../src/storage/analytics-engine-db.js";
import { DynamicDomainRegistry } from "../src/storage/domain-registry.js";
import { CollectorPluginRegistry } from "../src/tools/collector-plugins.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import { handleAnalyticsAction, type AnalyticsAction } from "../src/telegram/actions/analytics-actions.js";
import type { ActionExecutionContext, ActionHandlerDeps, ActionMutableState } from "../src/telegram/actions/types.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) await close(); });
const chatId = -12012;
const context = (role: ActionExecutionContext["role"]): ActionExecutionContext => ({
  api: {} as never, botId: 1, chatId, isGroupChat: true, userId: 42, displayName: "Fixture", role,
});

describe("Rule deletion authorization", () => {
  function setup() {
    const store = { deleteGroupRule: vi.fn(async () => ({ removed: ["Fixture rule"] })), deleteRule: vi.fn(async () => ({ removed: ["Global fixture"] })) };
    const audit = { log: vi.fn(async () => {}) };
    const executor = new ActionExecutor({} as any, store as any, {} as any, audit as any);
    const action: AiAction = { type: "delete_rule", match: "Fixture rule" };
    return { store, audit, executor, action };
  }

  it("excludes deletion from member catalog/discovery and includes exact intent metadata", () => {
    expect(discoverTools(["delete_rule", "search_history"], false)).toEqual(["search_history"]);
    expect(formatToolCatalog(false)).not.toContain("delete_rule:");
    expect(discoverTools(["delete_rule"], true)).toEqual(["delete_rule"]);
    expect(requiresExplicitUserIntent({ type: "delete_rule", match: "Fixture rule" })).toBe(true);
  });

  it.each([false, true])("denies member deletion even with approved action (scoped=%s)", async scoped => {
    const { store, audit, executor, action } = setup();
    const ctx = { ...context("member"), authorizedActions: [action], ...(scoped ? { allowedActions: ["delete_rule"] as const } : {}) };
    const discovered = await executor.executeAll([{ type: "discover_tools", names: ["delete_rule"] }], context("member"));
    expect(discovered.results).toEqual([{ tool: "discover_tools", status: "denied" }]);
    expect((await executor.executeAll([action], ctx)).results).toEqual([{ tool: "delete_rule", status: "denied" }]);
    expect(store.deleteGroupRule).not.toHaveBeenCalled();
    expect(store.deleteRule).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: "ai:delete_rule", status: "denied" }));
  });

  it.each(["admin", "owner"] as const)("requires exact intent for direct %s calls and accepts authorized group deletion", async role => {
    const { store, audit, executor, action } = setup();
    for (const scoped of [false, true]) {
      const ctx = { ...context(role), ...(scoped ? { allowedActions: ["delete_rule"] as const } : {}) };
      expect((await executor.executeAll([action], ctx)).results).toEqual([{ tool: "delete_rule", status: "denied" }]);
      expect((await executor.executeAll([action], { ...ctx, authorizedActions: [{ ...action }] })).results).toEqual([{ tool: "delete_rule", status: "denied" }]);
      expect(store.deleteGroupRule).not.toHaveBeenCalled();
    }
    const generate = vi.fn(async () => ({ text: '{"approvedIndices":[0]}', provider: "proxy" as const, durationMs: 1 }));
    const approved = await authorizeExplicitActions({ ai: { generate }, userRequest: "Xóa rule Fixture rule của nhóm", actions: [action] });
    const result = await executor.executeAll([action], { ...context(role), allowedActions: discoverTools(["delete_rule"], true), authorizedActions: approved });
    expect(result.results).toEqual([{ tool: "delete_rule", status: "success" }]);
    expect(store.deleteGroupRule).toHaveBeenCalledExactlyOnceWith(chatId, "Fixture rule");
    expect(store.deleteRule).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenLastCalledWith(expect.objectContaining({ status: "allowed", action: "ai:delete_rule" }));
  });

  it("requires owner for global deletion even when intent has been approved", async () => {
    const { executor, store, action } = setup();
    expect((await executor.executeAll([action], { ...context("admin"), isGroupChat: false, authorizedActions: [action] })).results)
      .toEqual([{ tool: "delete_rule", status: "denied" }]);
    expect(store.deleteRule).not.toHaveBeenCalled();
    expect((await executor.executeAll([action], { ...context("owner"), isGroupChat: false, authorizedActions: [action] })).results)
      .toEqual([{ tool: "delete_rule", status: "success" }]);
    expect(store.deleteRule).toHaveBeenCalledExactlyOnceWith("Fixture rule");
    expect(store.deleteGroupRule).not.toHaveBeenCalled();
  });
});

describe("Shared observation write boundary", () => {
  const date = "2026-12-14";
  async function setup(scope: "shared" | "group_private" = "shared", collectorPlugin = "manual") {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-permissions-"));
    const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
    const db = new GroupMemoryDb(sandbox);
    const registry = new DynamicDomainRegistry(sandbox, db);
    const analyticsDb = new AnalyticsEngineDb(db);
    const plugins = new CollectorPluginRegistry();
    const audit = { log: vi.fn(async () => {}) };
    cleanup.push(async () => {
      registry.closeAll(); db.closeAll();
      if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir()) || !path.basename(root).startsWith("cucsuc-permissions-")) throw new Error("Unexpected cleanup path");
      await fs.rm(root, { recursive: true, force: true });
    });
    const manifest = registry.registerDomain(chatId, { domainId: "shared_fixture", title: "Synthetic evidence", description: "Fixture", scope, collectorPlugin,
      domainClass: "signal_driven", computeMode: "numeric_series", evaluatorMode: "numeric_error", createdBy: "Fixture",
      metricSchema: { requiredFields: ["value"], numericFields: ["value"], positiveFields: ["value"], primaryNumericField: "value" } });
    const deps = { sandbox, memoryDb: db, domainRegistry: registry, analyticsDb, collectorPlugins: plugins, audit } as unknown as ActionHandlerDeps;
    const makeAction = (type: "ingest_observation" | "evaluate_predictions", sourceUrl?: string): AnalyticsAction => type === "ingest_observation"
      ? { type, domain: manifest.domainId, entityKey: "alpha", obsDate: date, metrics: { value: 120 }, ...(sourceUrl ? { sourceUrl } : {}) }
      : { type, domain: manifest.domainId, entityKey: "alpha", targetDate: date, actualMetrics: { value: 120 }, ...(sourceUrl ? { sourceUrl } : {}) };
    const run = async (action: AnalyticsAction, role: ActionExecutionContext["role"] = "member") => {
      const state: ActionMutableState = { lines: [], observations: [], isAdmin: true };
      await handleAnalyticsAction(action, context(role), deps, state);
      return state;
    };
    const prediction = () => analyticsDb.recordPrediction(chatId, { domain: manifest.domainId, entityKey: "alpha", targetDate: date,
      authorUserId: 42, authorName: "Fixture", prediction: { targetValue: 120 } });
    return { registry, analyticsDb, plugins, audit, manifest, deps, makeAction, run, prediction };
  }

  for (const scope of ["shared", "group_private"] as const) {
    for (const type of ["ingest_observation", "evaluate_predictions"] as const) {
      it.each(["member", "admin", "owner"] as const)(`${scope} / ${type} applies role %s at the handler boundary`, async role => {
        const f = await setup(scope);
        const original = f.registry.upsertObservation(chatId, f.manifest, { entityKey: "alpha", obsDate: date, metrics: { value: 100 }, sourceUrl: "https://source.test/original", validated: true });
        const pending = f.prediction();
        const state = await f.run(f.makeAction(type, "https://source.test/current"), role);
        if (scope === "shared" && role !== "owner") {
          expect(state.observations).toEqual([expect.objectContaining({ tool: type, status: "denied" })]);
          expect(f.registry.getSeries(chatId, f.manifest, "alpha", 10)).toEqual([original]);
          expect(f.analyticsDb.listPredictions(chatId, { status: "pending" })).toEqual([pending]);
          expect(f.audit.log).toHaveBeenCalledWith(expect.objectContaining({ status: "denied" }));
        } else {
          expect(state.observations.some(item => item.status === "denied")).toBe(false);
          expect(f.registry.getSeries(chatId, f.manifest, "alpha", 10)[0]).toMatchObject({ metrics: { value: 120 }, sourceUrl: "https://source.test/current" });
        }
      });
    }
  }

  it.each(["ingest_observation", "evaluate_predictions"] as const)("requires the current source on owner %s", async type => {
    const f = await setup();
    for (const source of [undefined, "file:///fixture", "https://name:pass@source.test/daily"]) {
      expect((await f.run(f.makeAction(type, source), "owner")).observations[0]).toMatchObject({ status: "denied" });
      expect(f.registry.getSeries(chatId, f.manifest, "alpha", 10)).toEqual([]);
    }
    expect(aiActionSchema.parse(f.makeAction(type, "https://source.test/current"))).toMatchObject({ sourceUrl: "https://source.test/current" });
  });

  it("lets members evaluate stored shared evidence without supplying a write payload", async () => {
    const f = await setup(); f.prediction();
    f.registry.upsertObservation(chatId, f.manifest, { entityKey: "alpha", obsDate: date, metrics: { value: 120 }, sourceUrl: "https://source.test/current", validated: true });
    const state = await f.run({ type: "evaluate_predictions", domain: f.manifest.domainId, entityKey: "alpha", targetDate: date });
    expect(state.observations.some(item => item.status === "denied")).toBe(false);
    expect(f.analyticsDb.listPredictions(chatId, { status: "evaluated" })).toHaveLength(1);
  });

  it.each(["ingest_observation", "evaluate_predictions"] as const)("enforces shared write policy through discovery and executor for %s", async type => {
    const f = await setup();
    const executor = new ActionExecutor(f.deps.sandbox, {} as any, {} as any, f.audit as any);
    executor.setAnalyticsEngine(f.analyticsDb, undefined);
    executor.setDynamicDomainAndCausalEngine(f.registry, f.plugins, undefined);
    const action = f.makeAction(type, "https://source.test/current");
    const scope = discoverTools([type], false);
    expect(scope).toEqual([type]);
    expect((await executor.executeAll([action], { ...context("member"), allowedActions: scope })).results)
      .toEqual([{ tool: type, status: "denied" }]);
    expect(f.registry.getSeries(chatId, f.manifest, "alpha", 10)).toEqual([]);
    const result = await executor.executeAll([action], { ...context("owner"), allowedActions: scope });
    expect(result.results.some(item => item.status === "denied" || item.status === "failed")).toBe(false);
    expect(f.registry.getSeries(chatId, f.manifest, "alpha", 10)[0]).toMatchObject({ metrics: { value: 120 }, sourceUrl: "https://source.test/current" });
  });

  it.each(["fetch", "backfill"] as const)("accepts a configured collector %s with source, independent of caller role", async mode => {
    const f = await setup("shared", "fixture"); f.prediction();
    const observation = { obsDate: date, metrics: { value: 120 }, sourceUrl: "https://source.test/collector" };
    f.plugins.register({ pluginId: "fixture", description: "Fixture", backfill: async () => ({ observations: [observation], sourceLabel: "fixture" }), fetchSingleDate: async () => observation });
    const state = await f.run(mode === "fetch" ? { type: "evaluate_predictions", domain: f.manifest.domainId, entityKey: "alpha", targetDate: date }
      : { type: "analyze_domain", domain: f.manifest.domainId, entityKey: "alpha" });
    expect(state.observations.some(item => item.status === "denied")).toBe(false);
    expect(f.registry.getSeries(chatId, f.manifest, "alpha", 10)[0]).toMatchObject({ metrics: { value: 120 }, sourceUrl: observation.sourceUrl });
  });

  it.each(["source", "manifest", "plugin"] as const)("rejects collector %s changes before a shared write", async failure => {
    const f = await setup("shared", "fixture"); const pending = f.prediction();
    f.plugins.register({ pluginId: "fixture", description: "Fixture", backfill: async () => ({ observations: [], sourceLabel: "fixture" }), fetchSingleDate: async () => {
      if (failure === "manifest") f.registry.registerDomain(chatId, { ...f.manifest, title: "Updated manifest" });
      if (failure === "plugin") f.plugins.register({ pluginId: "fixture", description: "Replacement", backfill: async () => ({ observations: [], sourceLabel: "fixture" }) });
      return { obsDate: date, metrics: { value: 120 }, sourceUrl: failure === "source" ? "" : "https://source.test/collector" };
    } });
    const state = await f.run({ type: "evaluate_predictions", domain: f.manifest.domainId, entityKey: "alpha", targetDate: date });
    expect(state.observations[0]).toMatchObject({ status: "denied" });
    expect(f.registry.getSeries(chatId, f.manifest, "alpha", 10)).toEqual([]);
    expect(f.analyticsDb.listPredictions(chatId, { status: "pending" })).toEqual([pending]);
    expect(f.audit.log).toHaveBeenCalledWith(expect.objectContaining({ status: "denied" }));
  });
});
