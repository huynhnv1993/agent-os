import { describe, expect, it, vi } from "vitest";
import { assessTurn, unknownAssessment } from "../src/ai/turn-assessment.js";

const asset = { id: "lesson-a", title: "Image markup", problemArchetype: "image editing", coreMechanism: "Mark requested regions", requiredTools: ["annotate_image"] };
const precondition = { id: "hint-a", requiredTool: "annotate_image", rationale: "Mark requested image" };
const decision = { intent: "task", feedback: "negative", assetIds: [asset.id], preconditionIds: [precondition.id] };
async function run(text: string) {
  const ai = { generate: vi.fn(async () => ({ text, provider: "gemini" as const, durationMs: 0 })) };
  const result = await assessTurn({ ai, request: "Please correct the marked region", speaker: "Fixture", recentTurns: [], assets: [asset], preconditions: [precondition] });
  return { result, ai };
}
describe("semantic assessment boundary", () => {
  it("binds custom routing to a current request, an active goal and a valid independent decision", async () => {
    const request = "Tra lại tài liệu kỹ thuật đã gửi";
    const choice = { route: "lookup", quote: "Tra lại tài liệu" };
    const assess = async (workflowGoal?: string, extra = {}) => {
      const ai = { generate: vi.fn(async () => ({ text: JSON.stringify({ ...decision, workflowMatch: choice, ...extra }) })) };
      return assessTurn({ ai, request, speaker: "A", workflowGoal, recentTurns: [], assets: [asset], preconditions: [precondition] });
    };
    expect((await assess("Tìm tài liệu")).workflowMatch).toEqual(choice);
    expect((await assess()).workflowMatch).toBeUndefined();
    for (const extra of [{ intent: "uncertain" }, { intent: "stop" }, { intent: "social" },
      { workflowMatch: { ...choice, quote: "older message" } }, { workflowMatch: { ...choice, quote: " " } },
      { workflowMatch: { ...choice, tool: "run" } }, { workflowMatch: { route: "default", quote: request } }]) {
      const result = await assess("Tìm tài liệu", extra);
      expect(result.feedback).toBe("negative");
      expect(result.workflowMatch).toBeUndefined();
    }
  });
  it("binds a recap count to a supplied request, including an explicit reply", async () => {
    const infer = async (request: string, replyRequest: string | undefined, count: number, anchor: string, intent = "task") => {
      const ai = { generate: vi.fn(async () => ({
        text: JSON.stringify({ ...decision, intent, recap: { count, anchor } }), provider: "gemini" as const, durationMs: 0,
      })) };
      const result = await assessTurn({ ai, request, replyRequest, speaker: "A", recentTurns: [], assets: [asset], preconditions: [precondition] });
      return result.recap;
    };
    const original = "What happened in the last 72 messages?";
    expect(await infer("Làm giúp mình", original, 72, "reply")).toEqual({ count: 72, anchor: "reply" });
    expect(await infer("Tóm lại 8 tin thôi", original, 8, "current")).toEqual({ count: 8, anchor: "current" });
    expect(await infer("Làm giúp mình", original, 7, "reply")).toBeUndefined();
    expect(await infer("Please continue", undefined, 72, "reply")).toBeUndefined();
    expect(await infer("Dừng lại", original, 72, "reply", "stop")).toBeUndefined();
    expect(await infer("explain code abc72def", original, 72, "current")).toBeUndefined();
    for (const [example, count] of [["Đi lúc 07:32", 32], ["Tin ngày 19/03/2026", 19], ["Từ ngày 2026-12-19", 12],
      ["Chi phí 12.50", 12], ["Từ -12 đến -5", 12], ["See https://example.test/12", 12]] as const) {
      expect(await infer(example, undefined, count, "current"), example).toBeUndefined();
    }
    expect(await infer("Chốt 12 tin, lúc 07:30.", original, 12, "current")).toEqual({ count: 12, anchor: "current" });
    expect(await infer("Tóm lại 8 tin thôi", original, 72, "reply")).toBeUndefined();
  });
  it("accepts one JSON fence from providers without extracting an assessment from unrelated prose", async () => {
    const json = JSON.stringify(decision);
    expect((await run("\u0060\u0060\u0060json\n" + json + "\n\u0060\u0060\u0060")).result).toEqual(decision);
    expect((await run("Perhaps " + json)).result).toEqual(unknownAssessment);
  });
  it("retains complete statements and only supplied task-state references", async () => {
    const recentTurns = [{ speaker: "An", text: "Bối cảnh. ".repeat(100) + "Không vượt 20 triệu." },
      { speaker: "Bot", text: "Thời hạn giao bản thử là ngày nào?" }];
    const selection = { goalRefs: ["current"], constraintRefs: ["turn:0"], pendingQuestionRefs: ["turn:1"] };
    const ai = { generate: vi.fn(async () => ({ text: JSON.stringify({ ...decision, taskContext: selection }), provider: "gemini" as const, durationMs: 0 })) };
    const result = await assessTurn({ ai, request: "Phân tích phương án hai", speaker: "An", recentTurns, assets: [asset], preconditions: [precondition] });
    expect(result.taskContext).toEqual(selection);
    expect(ai.generate.mock.calls[0]?.[0]).toContain("Không vượt 20 triệu.");
    expect(ai.generate.mock.calls[0]?.[0]).toContain('"ref":"turn:1"');
  });

  it("drops fabricated task references while preserving valid feedback", async () => {
    const { result } = await run(JSON.stringify({ ...decision, taskContext: { goalRefs: ["turn:99"], constraintRefs: [], pendingQuestionRefs: [] } }));
    expect(result).toEqual(decision);
  });

  it("clears selected goals and constraints when the semantic outcome is stop", async () => {
    const { result } = await run(JSON.stringify({ ...decision, intent: "stop", taskContext: { goalRefs: ["current"], constraintRefs: ["current"], pendingQuestionRefs: [] } }));
    expect(result.taskContext).toEqual({ goalRefs: [], constraintRefs: [], pendingQuestionRefs: [] });
  });
  it("keeps valid task feedback and permits only supplied candidate IDs with no tools", async () => {
    const { result, ai } = await run(JSON.stringify(decision));
    expect(result).toEqual(decision);
    expect(ai.generate.mock.calls[0]?.[1]).toMatchObject({ context: { phase: "assessment", allowedActions: [] } });
  });
  it.each(["social", "stop", "uncertain"])("drops all optional lessons for %s", async intent => {
    const { result } = await run(JSON.stringify({ ...decision, intent }));
    expect(result).toEqual({ ...decision, intent, assetIds: [], preconditionIds: [] });
  });
  it.each(["bad JSON", JSON.stringify({ ...decision, assetIds: ["invented"] }), JSON.stringify({ ...decision, preconditionIds: ["invented"] }), JSON.stringify({ ...decision, actions: [{ type: "add_rule" }] })])("fails closed for malformed or fabricated assessment %s", async text => {
    expect((await run(text)).result).toEqual(unknownAssessment);
  });
});
