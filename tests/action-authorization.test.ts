import { describe, expect, it, vi } from "vitest";
import { authorizeExplicitActions } from "../src/ai/action-authorization.js";
import type { AiAction } from "../src/ai/action-schema.js";

describe("Semantic authorization for persistent actions", () => {
  it("only submits schema-marked actions and approves exact proposals rather than entire tool names", async () => {
    const actions: AiAction[] = [
      { type: "search_history", query: "work" },
      { type: "add_memory", content: "Authorized fact" },
      { type: "add_memory", content: "Different fact" },
    ];
    const generate = vi.fn(async () => ({ text: '{"approvedIndices":[0,0]}', provider: "proxy" as const, durationMs: 1 }));
    const result = await authorizeExplicitActions({ ai: { generate }, userRequest: "Keep the authorized fact for later", actions });
    expect(result).toEqual([actions[1]]);
    expect(result[0]).toBe(actions[1]);
    const [prompt, options] = generate.mock.calls[0]! as unknown as [string, { context: { phase: string; allowedActions: string[]; messages: Array<{ content: string }> } }];
    expect(prompt).not.toContain('"type":"search_history"');
    expect(options.context.phase).toBe("authorization");
    expect(options.context.allowedActions).toEqual([]);
    expect(JSON.parse(options.context.messages[1]!.content).currentUserRequest).toBe("Keep the authorized fact for later");
  });

  it.each(['{"approvedIndices":[]}', '{"approvedIndices":[5]}', '{"approvedIndices":[-1]}', 'approved', '{"approvedIndices":[0],"override":true}'])("fails closed on denied or malformed decisions: %s", async (text) => {
    const generate = vi.fn(async () => ({ text, provider: "proxy" as const, durationMs: 1 }));
    expect(await authorizeExplicitActions({ ai: { generate }, userRequest: "Review previous work", actions: [{ type: "add_my_memory", content: "Unexpected" }] })).toEqual([]);
  });

  it("does not grant writes when the verifier fails", async () => {
    const generate = vi.fn().mockRejectedValue(new Error("offline"));
    expect(await authorizeExplicitActions({ ai: { generate }, userRequest: "Save this", actions: [{ type: "add_memory", content: "Fact" }] })).toEqual([]);
  });

  it("does not add an inference call to normal read-only tool batches", async () => {
    const generate = vi.fn();
    expect(await authorizeExplicitActions({ ai: { generate }, userRequest: "Look up work", actions: [{ type: "search_history", query: "work" }] })).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
  });
});
