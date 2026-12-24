import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgyBridgeClient } from "../src/ai/agy-bridge-client.js";
import { ImageGeneratorService } from "../src/ai/image-generator.js";
import { buildAgentPrompt } from "../src/ai/prompt-builder.js";
import { describeTools, formatToolCatalog } from "../src/ai/tool-discovery.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import type { ActionExecutionContext } from "../src/telegram/actions/types.js";
import type { GroupPublisher } from "../src/telegram/publisher.js";

let root: string;
let sandbox: SandboxFs;
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const imageResponse = () => Response.json({ imageBase64: jpeg.toString("base64"), mimeType: "image/jpeg", durationMs: 2 });
const context = { api: {}, chatId: -12023, userId: 1, displayName: "Fixture", role: "owner", isGroupChat: true, botId: 99 } as ActionExecutionContext;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "operation-capability-"));
  sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  await sandbox.writeBinaryFile("uploads/reference.jpg", jpeg, 1024);
});
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
function bridgeFixture() {
  const client = new AgyBridgeClient({ baseUrl: "http://bridge.test", token: "synthetic-token" });
  const generator = new ImageGeneratorService(sandbox, { provider: "agy-bridge", agyBridgeClient: client });
  const executor = new ActionExecutor(sandbox, new KnowledgeStore(sandbox), {} as GroupPublisher, new AuditLogger(sandbox), generator);
  return { client, generator, executor };
}

it("reports static adapter support and missing configuration without network probes", () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  const pollinations = new ImageGeneratorService(sandbox, { provider: "pollinations" });
  expect(pollinations.getOperationCapabilities()).toEqual([
    { operation: "generate_photo", status: "unknown", checkedAt: null, expiresAt: null, evidence: "not_checked" },
    { operation: "edit_photo", status: "unsupported", checkedAt: expect.any(String), expiresAt: null, evidence: "adapter_unsupported" },
  ]);
  const missing = new ImageGeneratorService(sandbox, { provider: "agy-bridge" });
  expect(missing.getOperationCapabilities()).toEqual(["generate_photo", "edit_photo"].map(operation => ({
    operation, status: "unconfigured", checkedAt: expect.any(String), expiresAt: null, evidence: "configuration_missing",
  })));
  const noKey = new ImageGeneratorService(sandbox, { provider: "openai", openaiApiKey: " " });
  expect(noKey.getOperationCapabilities()[0]).toMatchObject({ status: "unconfigured", evidence: "configuration_missing" });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([503, 404, 429, 401, 400])("uses real operation HTTP %s evidence independently of a healthy process", async status => {
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async input =>
    String(input).endsWith("/health") ? Response.json({ ok: true }) : new Response("SENSITIVE_BODY_CANARY", { status }));
  const { client, generator, executor } = bridgeFixture();
  expect(await client.health()).toEqual({ ok: true });
  expect(generator.getOperationCapabilities().map(item => item.status)).toEqual(["unknown", "unknown"]);
  await expect(generator.editAndSave({ sourceRelativePath: "uploads/reference.jpg", prompt: "Increase contrast" })).rejects.toThrow(`HTTP ${status}`);
  const statusMap = { 503: ["degraded", "service_unavailable"], 404: ["unsupported", "endpoint_unsupported"],
    429: ["degraded", "rate_limited"], 401: ["degraded", "access_rejected"], 400: ["unknown", "request_rejected"] };
  const expected = statusMap[status as keyof typeof statusMap]!;
  expect(generator.getOperationCapabilities()).toEqual([
    { operation: "generate_photo", status: "unknown", checkedAt: null, expiresAt: null, evidence: "not_checked" },
    { operation: "edit_photo", status: expected[0], checkedAt: expect.any(String), expiresAt: expect.any(String), evidence: expected[1] },
  ]);
  const result = await executor.executeAll([{ type: "discover_tools", names: ["edit_photo", "generate_photo"] }], context);
  const schemas = JSON.parse(result.observations[0]!.output) as Array<Record<string, unknown>>;
  expect(schemas.map(schema => schema["x-operation-capability"])).toEqual(generator.getOperationCapabilities());
  expect(result.operationCapabilities).toEqual(generator.getOperationCapabilities());
  expect(JSON.stringify(result)).not.toContain("SENSITIVE_BODY_CANARY");
  expect(JSON.stringify(result)).not.toContain("synthetic-token");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("attests only the operation that produced an artifact and forgets readiness after expiry/restart", async () => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(new Date("2026-12-15T04:00:00Z"));
  const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => imageResponse());
  const { generator, client } = bridgeFixture();
  const generated = await generator.generateAndSave({ prompt: "A synthetic blue square" });
  expect(await sandbox.exists(generated.relativePath)).toBe(true);
  expect(generator.getOperationCapabilities().map(item => item.status)).toEqual(["available", "unknown"]);
  await generator.editAndSave({ sourceRelativePath: "uploads/reference.jpg", prompt: "Increase contrast" });
  const confirmed = generator.getOperationCapabilities();
  expect(confirmed.map(item => item.status)).toEqual(["available", "available"]);
  expect(confirmed.every(item => item.checkedAt === "2026-12-15T04:00:00.000Z")).toBe(true);
  await expect(generator.editAndSave({ sourceRelativePath: "uploads/missing.jpg", prompt: "Edit" })).rejects.toThrow();
  expect(generator.getOperationCapabilities()).toEqual(confirmed);
  vi.setSystemTime(new Date("2026-12-15T04:05:01Z"));
  expect(generator.getOperationCapabilities()).toEqual(confirmed.map(item => ({ ...item, status: "unknown", evidence: "expired" })));
  const restarted = new ImageGeneratorService(sandbox, { provider: "agy-bridge", agyBridgeClient: client });
  expect(restarted.getOperationCapabilities().map(item => item.checkedAt)).toEqual([null, null]);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("does not mistake model/error text or an invalid response for endpoint support", async () => {
  const { generator, client } = bridgeFixture();
  vi.spyOn(client, "editImage").mockRejectedValue(new Error("Model text says HTTP 404; this is not transport evidence"));
  await expect(generator.editAndSave({ sourceRelativePath: "uploads/reference.jpg", prompt: "Edit" })).rejects.toThrow();
  expect(generator.getOperationCapabilities()[1]).toMatchObject({ status: "unknown", evidence: "unverified_result" });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ imageBase64: "" }));
  await expect(generator.generateAndSave({ prompt: "Draw" })).rejects.toThrow();
  expect(generator.getOperationCapabilities()[0]).toMatchObject({ status: "unknown", evidence: "unverified_result" });
});

it("does not attribute a model override success to the configured model", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ b64_json: jpeg.toString("base64") }] }));
  const generator = new ImageGeneratorService(sandbox, { provider: "openai", openaiApiKey: "synthetic-key", openaiModel: "configured-image" });
  await generator.generateAndSave({ prompt: "A test square", model: "other-image" });
  expect(generator.getOperationCapabilities()[0]).toMatchObject({ status: "unknown", checkedAt: null });
});

it("keeps readiness evidence separate from schema discovery and caller permissions", async () => {
  const executor = new ActionExecutor(sandbox, new KnowledgeStore(sandbox), {} as GroupPublisher, new AuditLogger(sandbox));
  const result = await executor.executeAll([{ type: "discover_tools", names: ["edit_photo", "add_rule"] }], { ...context, role: "member" });
  expect(result.observations[0]!.availableActions).toEqual(["edit_photo"]);
  expect(result.observations[0]!.output).not.toContain('"const":"add_rule"');
  expect(JSON.parse(result.observations[0]!.output)[0]["x-operation-capability"]).toMatchObject({ status: "unconfigured" });
  expect(JSON.parse(describeTools(["search_history"]))[0]["x-operation-capability"])
    .toEqual({ operation: "search_history", status: "unknown", checkedAt: null, expiresAt: null, evidence: "not_checked" });
});

it("carries current evidence into the catalog and no-action answers despite optimistic old memory", () => {
  const generator = new ImageGeneratorService(sandbox, { provider: "pollinations" });
  const capabilities = generator.getOperationCapabilities();
  const catalog = formatToolCatalog(false, capabilities);
  expect(catalog).toContain('"status":"unsupported"');
  expect(catalog).toContain("Health checks and old conversations do not attest an operation");
  const prompt = buildAgentPrompt({ botWakeName: "Fixture", rulesMarkdown: "", memoryMarkdown: "Old bot said all image tools are ready.",
    callerName: "Fixture", callerIsAdmin: false, allowActions: false, userPrompt: "Can you edit this image?", operationCapabilities: capabilities });
  expect(prompt).toContain(JSON.stringify(capabilities));
  expect(prompt).toContain("không suy readiness từ health hoặc lịch sử hội thoại");
});
