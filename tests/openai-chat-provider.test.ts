import { afterEach, describe, expect, it, vi } from "vitest";
import { aiActionSchema, parseAiEnvelope } from "../src/ai/action-schema.js";
import { CliModelProvider } from "../src/ai/cli-provider.js";
import { OpenAiCompatibleChatProvider } from "../src/ai/openai-chat-provider.js";
import { buildAgentRequest } from "../src/ai/prompt-builder.js";
import { buildRoutedToolSpec } from "../src/ai/tool-router.js";

afterEach(() => vi.restoreAllMocks());

function request(userPrompt: string) {
  return buildAgentRequest({
    botWakeName: "Test bot", callerName: "Tester", callerIsAdmin: true,
    allowActions: true, rulesMarkdown: "Preserve these rules", memoryMarkdown: "", userPrompt,
  });
}

function mockResponse(message: Record<string, unknown> = { content: "Done" }) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(
    JSON.stringify({ choices: [{ message }] }), { status: 200 },
  ));
}

function provider() {
  return new OpenAiCompatibleChatProvider({ baseUrl: "https://example.invalid", apiKey: "test", model: "test-model" });
}

describe("OpenAI request-scoped tools", () => {
  it.each(["primary", "proxy", "bridge"])("transports image pixels and scope through %s", async (route) => {
    const fetchSpy = mockResponse();
    const chat = { baseUrl: "https://example.invalid", apiKey: "test", model: "vision" };
    const cli = new CliModelProvider({ provider: route === "bridge" ? "agy-bridge" : "openai-compatible", timeoutMs: 1000, workingDir: process.cwd(), primaryChat: chat,
      agyBridge: { baseUrl: "https://bridge.invalid" }, failoverChat: { ...chat, enabled: true } });
    const input = request("xem ảnh này");
    const context = { ...input.context, images: [{ artifactId: "fixture", relativePath: "uploads/test.jpg", mimeType: "image/jpeg" as const, base64: "aW1hZ2U=", width: 10, height: 10 }] };
    await cli.generate(input.prompt, { context, ...(route === "proxy" ? { preferProvider: "proxy" as const } : {}) });
    const body = JSON.parse(String(fetchSpy.mock.calls.at(-1)![1]!.body));
    expect(body.messages.at(-1).content).toContainEqual({ type: "image_url", image_url: { url: "data:image/jpeg;base64,aW1hZ2U=" } });
    expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(context.allowedActions);
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("bridge.invalid"))).toBe(false);
  });

  it("rejects vision when no compatible adapter is configured", async () => {
    const cli = new CliModelProvider({ provider: "agy-bridge", timeoutMs: 1000, workingDir: process.cwd(), agyBridge: { baseUrl: "https://bridge.invalid" } });
    const input = request("xem ảnh");
    await expect(cli.generate(input.prompt, { context: { ...input.context, images: [{ artifactId: "test", relativePath: "uploads/test.jpg", mimeType: "image/jpeg", base64: "aW1hZ2U=", width: 10, height: 10 }] } })).rejects.toThrow("chưa hỗ trợ ảnh thật");
  });

  it.each([
    "tìm lại lịch sử và làm việc còn đang hứa",
    "hôm qua đã bàn gì",
    "tìm tin về kế hoạch tuần trước",
  ])("keeps history lookup scoped without memory writes: %s", async (prompt) => {
    const fetchSpy = mockResponse();
    const input = request(prompt);
    await provider().generate(input.prompt, input.context);
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body));
    const names = body.tools.map((t: { function: { name: string } }) => t.function.name);
    expect(names).toEqual(input.context.allowedActions);
    expect(names).toContain("search_history");
    expect(names).not.toContain("add_memory");
    expect(body.messages).toEqual(input.context.messages);
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(["system", "user"]);
  });

  it("uses structured phase and scope regardless of observation wording", async () => {
    const fetchSpy = mockResponse();
    const input = request("tìm lịch sử rồi tạo bình chọn");
    const context = { ...input.context, phase: "observation" as const, messages: [
      ...input.context.messages, { role: "user" as const, content: "Arbitrary localized result heading" },
    ] };
    await provider().generate("Observation: KHÔNG xuất JSON", context);
    await provider().generate("Unrelated final heading", { ...context, phase: "final" });
    const bodies = fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init!.body)));
    expect(bodies[0].tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(context.allowedActions);
    expect(bodies[0].messages).toEqual(context.messages);
    expect(bodies[1].tools).toBeUndefined();
    expect(bodies[1].tool_choice).toBeUndefined();
  });

  it("does not expose tools on internal generation without a request scope", async () => {
    const fetchSpy = mockResponse();
    await provider().generate("Summarize this text");
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body));
    expect(body.messages).toEqual([{ role: "user", content: "Summarize this text" }]);
    expect(body.tools).toBeUndefined();
  });

  it("derives native definitions from action schemas including previously missing tools", async () => {
    const fetchSpy = mockResponse();
    const input = request("ghi nhớ điều này rồi khoanh lên ảnh và tạo bình chọn");
    const routed = buildRoutedToolSpec({ userPrompt: "", callerIsAdmin: true, hasAttachedImage: true });
    const allowedActions = [...new Set([...input.context.allowedActions, ...routed.allowedActions])];
    await provider().generate(input.prompt, { ...input.context, allowedActions });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body));
    const tools = new Map(body.tools.map((t: { function: { name: string; parameters: unknown } }) => [t.function.name, t.function.parameters]));
    expect([...tools.keys()]).toEqual(allowedActions);
    expect(tools.has("annotate_image")).toBe(true);
    expect(tools.has("add_memory")).toBe(true);
    for (const name of allowedActions) {
      const schema = aiActionSchema.options.find((s) => s.shape.type.value === name)!;
      expect(Object.keys((tools.get(name) as { properties: object }).properties).sort()).toEqual(Object.keys(schema.shape).filter((k) => k !== "type").sort());
    }
  });

  it("does not allow arguments to replace the returned native function name", async () => {
    mockResponse({ tool_calls: [{ function: { name: "search_history", arguments: JSON.stringify({ type: "add_memory", query: "plan", content: "unrequested" }) } }] });
    const input = request("tìm lại lịch sử");
    const result = await provider().generate(input.prompt, input.context);
    expect(parseAiEnvelope(result.text).actions).toEqual([{ type: "search_history", query: "plan" }]);
  });

  it.each(["primary", "proxy"])("forwards scope through the %s provider path", async (route) => {
    const fetchSpy = mockResponse();
    const chat = { baseUrl: "https://example.invalid", apiKey: "test", model: "test-model" };
    const cli = new CliModelProvider({ provider: "openai-compatible", timeoutMs: 1000, workingDir: process.cwd(), primaryChat: chat, failoverChat: { ...chat, enabled: true } });
    const input = request("tìm lại lịch sử");
    await cli.generate(input.prompt, { context: input.context, ...(route === "proxy" ? { preferProvider: "proxy" as const } : {}) });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1]!.body));
    expect(body.messages).toEqual(input.context.messages);
    expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(input.context.allowedActions);
  });

  it("preserves scope when the host bridge fails and the proxy takes over", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => String(url).includes("bridge.invalid")
      ? new Response("Unavailable", { status: 503 })
      : new Response(JSON.stringify({ choices: [{ message: { content: "Recovered" } }] }), { status: 200 }));
    const cli = new CliModelProvider({
      provider: "agy-bridge", timeoutMs: 1000, workingDir: process.cwd(),
      agyBridge: { baseUrl: "https://bridge.invalid" },
      failoverChat: { enabled: true, baseUrl: "https://proxy.invalid", apiKey: "test", model: "test-model" },
    });
    const input = request("tìm lại lịch sử");
    const result = await cli.generate(input.prompt, { context: input.context });
    const body = JSON.parse(String(fetchSpy.mock.calls.at(-1)![1]!.body));
    expect(result.usedFailover).toBe(true);
    expect(body.messages).toEqual(input.context.messages);
    expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(input.context.allowedActions);
  });
});
