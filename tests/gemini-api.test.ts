import { afterEach, describe, expect, it, vi } from "vitest";
import { CliModelProvider } from "../src/ai/cli-provider.js";
import { buildAgentRequest } from "../src/ai/prompt-builder.js";
import { parseAiEnvelope } from "../src/ai/action-schema.js";
import { generateGeminiContent } from "../src/ai/gemini-api.js";

afterEach(() => vi.restoreAllMocks());

describe("Gemini generateContent", () => {
  it("keeps roles, routed tool contract, observation evidence and image bytes with the correct request", async () => {
    const bot = new CliModelProvider({ provider: "gemini-api", geminiApiKey: "synthetic-google-key", model: "models/new-id",
      timeoutMs: 2000, workingDir: ".", failoverChat: { enabled: true, model: "alternative", baseUrl: "https://unused.invalid", apiKey: "unused" } });
    const content = JSON.stringify({ reply: "", actions: [{ type: "search_history", query: "meeting" }] });
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({
      candidates: [{ content: { parts: [{ thought: true, text: "hidden" }, { text: content }] } }],
    }));
    const input = buildAgentRequest({ botWakeName: "Bot", callerName: "Member", callerIsAdmin: false, allowActions: true,
      rulesMarkdown: "fixture-rule", memoryMarkdown: "", userPrompt: "tìm lại lịch sử" });
    const result = await bot.generate(input.prompt, { context: { ...input.context, phase: "observation",
      messages: [...input.context.messages, { role: "assistant", content: "prior" }, { role: "user", content: "evidence" }],
      images: [{ artifactId: "a", relativePath: "test.jpg", width: 1, height: 2, mimeType: "image/jpeg", base64: "YWJj" }] } });
    expect(parseAiEnvelope(result.text)).toEqual(JSON.parse(content));
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/new-id:generateContent");
    expect(options).toMatchObject({ redirect: "error", headers: { "x-goog-api-key": "synthetic-google-key" } });
    const payload = JSON.parse(String(options?.body));
    expect(payload.systemInstruction.parts[0].text).toContain("fixture-rule");
    expect(payload.systemInstruction.parts.at(-1).text).toContain(input.context.allowedActions.join(", "));
    expect(payload.contents).toEqual([
      { role: "user", parts: [{ text: "tìm lại lịch sử" }] },
      { role: "model", parts: [{ text: "prior" }] },
      { role: "user", parts: [{ text: "evidence" }, { text: expect.stringContaining("Image artifact a") },
        { inlineData: { mimeType: "image/jpeg", data: "YWJj" } }] },
    ]);
    await bot.generateReadOnly("question", { ...input.context, images: [], messages: [{ role: "user", content: "question" }] });
    expect(fetcher.mock.calls[1]![0]).toBe(url);
    expect(JSON.parse(String(fetcher.mock.calls[1]![1]!.body))).toEqual({ contents: [{ role: "user", parts: [{ text: "question" }] }] });
  });

  it("preserves cancellation and refuses missing, thought-only or function-only answers", async () => {
    const options = { model: "test", baseUrl: "https://fixture.invalid", apiKey: "synthetic", timeoutMs: 3000 };
    const abort = new AbortController();
    abort.abort();
    await expect(generateGeminiContent(options, "request", { phase: "final", messages: [], allowedActions: [], signal: abort.signal },
      async (_url, _headers, _body, signal) => { signal.throwIfAborted(); })).rejects.toThrow();
    for (const parts of [[], [{ text: "internal", thought: true }], [{ functionCall: { name: "ignored" } }]]) {
      await expect(generateGeminiContent(options, "request", undefined, async () => ({ candidates: [{ content: { parts } }] })))
        .rejects.toThrow("nội dung hợp lệ");
    }
  });
});
