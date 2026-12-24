import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { CognitiveAutoCompiler, type CompileTurnInput } from "../src/ai/cognitive-compiler.js";
import { admitLearningSources, type LearningSource, type LearningToolStatus } from "../src/ai/learning-admission.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";
import { CognitiveAssetStore } from "../src/storage/cognitive-asset-store.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.restoreAllMocks(); });
const sourceText = "Khi migration PostgreSQL, CREATE INDEX CONCURRENTLY cho phép ghi trong lúc tạo index. Không chạy lệnh này bên trong transaction BEGIN/COMMIT.";
const outcome = { generation: "completed", delivery: "delivered", validation: "passed" } as const;
const source = (overrides: Partial<LearningSource> = {}): LearningSource => ({
  sourceRef: "doc_chunk:postgres_reference", chatId: -101, kind: "document", content: sourceText, status: "success", ...overrides,
});
const input = (overrides: Partial<CompileTurnInput> = {}): CompileTurnInput => ({
  chatId: -101, speaker: "Fixture", question: "Phân tích quy trình migration PostgreSQL an toàn", answer: "UNSUPPORTED_ANSWER ".repeat(12),
  outcome, sources: [source()], toolResults: [], ...overrides,
});
async function fixture(ai?: { generate: ReturnType<typeof vi.fn> }) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "learning-admission-"));
  const sandbox = new SandboxFs(root); await sandbox.ensureRoot();
  const db = new GroupMemoryDb(sandbox), store = new CognitiveAssetStore(sandbox, db);
  const compiler = new CognitiveAutoCompiler(store, { ai });
  cleanups.push(async () => { store.closeVault(); db.closeAll(); await fs.rm(root, { recursive: true, force: true }); });
  return { store, compiler };
}

it.each<LearningToolStatus>(["failed", "partial", "denied", "unknown"])("does not treat an attempted %s web result as learning evidence", async status => {
  const ai = { generate: vi.fn() };
  const f = await fixture(ai);
  const result = await f.compiler.compileTurn(input({ executedTools: ["fetch_url"],
    toolResults: [{ tool: "fetch_url", status }], sources: [source({ tool: { name: "fetch_url", resultIndex: 0 } })] }));
  expect(result).toEqual({ status: "skipped", reason: "no_supported_source" });
  expect(ai.generate).not.toHaveBeenCalled();
  expect(f.store.listAssets(-101)).toEqual([]);
});

it("fails closed for legacy turns without outcome and for successful tools without source content", async () => {
  const f = await fixture();
  const legacy = input(); delete legacy.outcome;
  expect(await f.compiler.compileTurn(legacy)).toEqual({ status: "skipped", reason: "unconfirmed_turn_outcome" });
  expect(await f.compiler.compileTurn(input({ sources: [], toolResults: [{ tool: "fetch_url", status: "success" }] })))
    .toEqual({ status: "skipped", reason: "no_supported_source" });
});

it("retains valid no-tool learning from an attributed source without copying the generated answer", async () => {
  const f = await fixture();
  const result = await f.compiler.compileTurn(input());
  expect(result.status).toBe("created");
  expect(result.asset).toMatchObject({ lifecycle: "candidate", coreMechanism: sourceText, scope: "group" });
  expect(JSON.stringify(result.asset)).not.toContain("UNSUPPORTED_ANSWER");
  expect(f.store.getLinksForAsset(-101, result.asset!.id)).toContainEqual(expect.objectContaining({
    relation: "uses_data", toId: expect.stringMatching(/^source:/), rationale: "document: doc_chunk:postgres_reference",
  }));
});

it("admits only the supported source in a mixed turn, including separate outcomes for the same tool", async () => {
  const f = await fixture();
  const result = await f.compiler.compileTurn(input({ executedTools: ["fetch_url", "fetch_url"],
    toolResults: [{ tool: "fetch_url", status: "success" }, { tool: "fetch_url", status: "failed" }],
    sources: [source({ tool: { name: "fetch_url", resultIndex: 0 } }),
      source({ sourceRef: "https://example.test/failed", content: "FAILED_SOURCE ".repeat(20), tool: { name: "fetch_url", resultIndex: 1 } })],
  }));
  expect(result.asset?.coreMechanism).toBe(sourceText);
  expect(f.store.getLinksForAsset(-101, result.asset!.id).filter(link => link.toId.startsWith("source:"))).toHaveLength(1);
});

it("rejects cross-chat, retracted and unattested tool-result sources", () => {
  const result = admitLearningSources(-101, input({ sources: [source({ chatId: -202 }),
    source({ status: "retracted" }), source({ kind: "tool_result" }),
    source({ tool: { name: "analyze_domain", resultIndex: 0 } })],
    toolResults: [{ tool: "fetch_url", status: "success" }],
  }));
  expect(result.sources).toEqual([]);
});

it("keeps trailing source conditions intact and omits oversized evidence rather than clipping it", async () => {
  const f = await fixture();
  const content = "PostgreSQL migration requires capacity checks. ".repeat(12) + "Never use CONCURRENTLY inside a transaction.";
  const result = await f.compiler.compileTurn(input({ sources: [source({ content })] }));
  expect(result.asset?.coreMechanism).toBe(content);
  const large = source({ content: "PostgreSQL migration needs validation. ".repeat(180) + "NOT VALID IN PRODUCTION" });
  expect(admitLearningSources(-101, input({ sources: [large] })).sources).toEqual([]);
});

it("does not clip a source longer than a stored mechanism when synthesis is unavailable", async () => {
  const f = await fixture();
  const result = await f.compiler.compileTurn(input({ sources: [source({ content: "PostgreSQL validation condition. ".repeat(40) })] }));
  expect(result).toEqual({ status: "skipped", reason: "source_requires_supported_synthesis" });
});

it("uses source evidence in utility prompts and preserves the source fallback when synthesis fails", async () => {
  const ai = { generate: vi.fn(async (prompt: string) => {
    expect(prompt).toContain(sourceText);
    expect(prompt).not.toContain("UNSUPPORTED_ANSWER");
    throw new Error("utility unavailable");
  }) };
  const f = await fixture(ai);
  const result = await f.compiler.compileTurn(input());
  expect(result.asset?.coreMechanism).toBe(sourceText);
  expect(result.asset?.lifecycle).toBe("candidate");
});

it("does not let a newly generated candidate silently enrich an already active asset", async () => {
  const f = await fixture();
  const created = await f.compiler.compileTurn(input());
  f.store.setLifecycle(-101, created.asset!.id, "active");
  const before = f.store.getAssetById(-101, created.asset!.id);
  const result = await f.compiler.compileTurn(input());
  expect(result).toMatchObject({ status: "rejected", reason: "existing_asset_requires_review" });
  expect(f.store.getAssetById(-101, created.asset!.id)).toEqual(before);
});

it.each(["delivery", "validation", "generation"] as const)("withholds factual learning after an unconfirmed %s outcome", async stage => {
  const f = await fixture();
  const result = await f.compiler.compileTurn(input({ outcome: { ...outcome, [stage]: "unknown" } }));
  expect(result).toEqual({ status: "skipped", reason: "unconfirmed_turn_outcome" });
});

it("deduplicates source versions and removes signed URL parameters from evidence text and links", () => {
  const document = source({ sourceRef: "https://example.test/manual?token=private#fragment" });
  const result = admitLearningSources(-101, input({ sources: [document, document] }));
  expect(result.sources).toHaveLength(1);
  expect(result.context).toContain("https://example.test/manual");
  expect(result.context).not.toMatch(/private|token=|fragment/);
  expect(admitLearningSources(-101, input({ sources: [source({ sourceRef: "C:\\private\\notes.txt" })] })).context).not.toContain("C:");
});
