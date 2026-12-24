import { afterEach, describe, expect, it, vi } from "vitest";
import { isBlankHistorySearch, parseAiEnvelope } from "../src/ai/action-schema.js";
import { parseAgyJsonStdout } from "../src/ai/agy-provider.js";
import { CliModelProvider, parseGeminiJsonStdout } from "../src/ai/cli-provider.js";
import {
  buildConversationTitle,
  extractWakePrompt,
  isUnmuteIntent,
  shouldEvaluateAmbient,
} from "../src/telegram/commands.js";
import { normalizeReactionEmoji } from "../src/telegram/expression-service.js";

describe("parseAiEnvelope", () => {
  it("never returns keyword-free searches as text or runs a partial action batch", () => {
    const action = { query: " ", limit: 15, maxBytes: 24576, type: "search_history" };
    const raw = JSON.stringify({ reply: "", actions: [action] });
    const fenced = "\u0060\u0060\u0060json\n" + raw + "\n\u0060\u0060\u0060";
    const invalid = [raw.slice(0,-5), JSON.stringify(raw), JSON.stringify({ reply: raw }),
      JSON.stringify({ actions: [action, {type: "add_memory", content: "not authorized"}] }),
      JSON.stringify({ reply: "Đã tìm xong", actions: [action] })];
    for (const text of [raw, fenced, ...invalid]) {
      const parsed = parseAiEnvelope(text);
      expect(parsed.actions).toEqual([]);
      expect(parsed.reply).not.toMatch(/search_history|query|maxBytes|not authorized|Đã tìm xong|[{}]/);
      expect(isBlankHistorySearch(text)).toBe(text === raw || text === fenced);
    }
    const valid = { reply: "", actions: [{ ...action, query: "mã dự án" }] };
    expect(parseAiEnvelope(JSON.stringify(valid))).toEqual(valid);
    expect(isBlankHistorySearch(JSON.stringify(valid))).toBe(false);
  });
  it("treats format-only history queries as empty without changing visible search text", () => {
    const search = (query: string) => JSON.stringify({ reply: "", actions: [{ type: "search_history", query }] });
    for (const query of ["\u200b", " \u200c\uFEFF", "\u2060\u00a0", "\u0000\n"]) {
      const raw = search(query);
      expect(parseAiEnvelope(raw).actions).toEqual([]);
      expect(isBlankHistorySearch(raw)).toBe(true);
    }
    const visible = search("Báo cáo 👩‍💻");
    expect(parseAiEnvelope(visible)).toEqual(JSON.parse(visible));
    expect(isBlankHistorySearch(visible)).toBe(false);
  });

  it("rejects wrapped control data instead of executing an embedded example or part of a batch", () => {
    const command = JSON.stringify({ reply: "", actions: [{ type: "search_history", query: "fixture" }] });
    const fence = (s: string) => "\u0060\u0060\u0060json\n" + s + "\n\u0060\u0060\u0060";
    for (const raw of [fence("[" + command + "]"), "Example: " + command, command + " ]",
      JSON.stringify({ ...JSON.parse(command), tool_calls: [{}] }), command + "\n" + fence(command)]) {
      const parsed = parseAiEnvelope(raw);
      expect(parsed.actions).toEqual([]);
      expect(parsed.reply).not.toMatch(/search_history|fixture|actions|tool_calls/);
    }
    expect(parseAiEnvelope(fence(command))).toEqual(JSON.parse(command));
  });

  it("accepts a detailed photo description without publishing it", () => {
    const action = { prompt: "A dancing musician ".repeat(40).slice(0, 735), caption: "Ảnh mới", type: "generate_photo" };
    const envelope = { reply: "", actions: [action] };
    expect(parseAiEnvelope(JSON.stringify(envelope))).toEqual(envelope);
  });

  it("never promotes broken, nested or mixed tool data to chat or partial execution", () => {
    const bad = { prompt: "PRIVATE_DESCRIPTION".repeat(220), type: "generate_photo" };
    const raw = JSON.stringify({ reply: "Đã gửi", actions: [{ type: "react_message", emoji: "👍" }, bad] });
    for (const candidate of [
      raw, "Đây là kết quả\n```json\n" + raw + "\n```", raw.slice(0, -30), JSON.stringify(raw),
      JSON.stringify({ reply: raw, actions: [] }), JSON.stringify({ actions: [ { ...bad, prompt: "A kitten", caption: raw } ] }),
      JSON.stringify({ actions: [{ type: "unknown_call", arguments: "PRIVATE_DESCRIPTION" }] }),
      '{"reply":"Đã gửi","actions":{', '{"tool_calls":[{"function":{"arguments":"PRIVATE_DESCRIPTION"}}]}',
      JSON.stringify([bad]), JSON.stringify({ type: "generate_photo", prompt: "PRIVATE_DESCRIPTION" }),
      JSON.stringify({ actions: "broken" }) + "\n```json\n" + JSON.stringify({ actions: [{ type: "react_message", emoji: "👍" }] }) + "\n```",
    ]) {
      const parsed = parseAiEnvelope(candidate);
      expect(parsed.actions).toEqual([]);
      expect(parsed.reply).toBeTruthy();
      expect(parsed.reply).not.toMatch(/PRIVATE_DESCRIPTION|Đã gửi|[{}]|unknown_call|generate_photo|tool_calls/);
    }
    for (const normal of ['{"foo":"bar"}', 'Ví dụ {"prompt":"vẽ mèo"}', 'API trả về HTTP 503.', 'Dùng actions để cấu hình.']) {
      expect(parseAiEnvelope(normal)).toEqual({ reply: normal, actions: [] });
    }
  });

  it("parses fenced JSON envelopes with valid actions", () => {
    const raw = [
      "```json",
      JSON.stringify({
        reply: "Ok lưu luôn!",
        actions: [
          { type: "add_memory", content: "Nhóm họp lúc 9h sáng" },
          { type: "post_link", url: "https://example.com", caption: "Tài liệu mới" },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseAiEnvelope(raw);
    expect(parsed.reply).toBe("Ok lưu luôn!");
    expect(parsed.actions).toHaveLength(2);
    expect(parsed.actions[0]?.type).toBe("add_memory");
  });

  it("falls back safely to plain text when model does not emit JSON", () => {
    const parsed = parseAiEnvelope("Hỏi gì hỏi lẹ lên!");
    expect(parsed).toEqual({ reply: "Hỏi gì hỏi lẹ lên!", actions: [] });
  });

  it("parses silent and reaction-only envelopes cleanly without leaking raw JSON, and maps 🤐 to 🙊", () => {
    const reactionOnly = parseAiEnvelope(
      JSON.stringify({
        reply: "",
        actions: [{ type: "react_message", emoji: "🤐" }],
      }),
    );
    expect(reactionOnly.reply).toBe("");
    expect(reactionOnly.actions).toEqual([{ type: "react_message", emoji: "🤐" }]);
    expect(normalizeReactionEmoji("🤐")).toBe("🙊");
    expect(normalizeReactionEmoji("🤫")).toBe("🙊");

    const pureSilent = parseAiEnvelope(JSON.stringify({ reply: "", actions: [] }));
    expect(pureSilent).toEqual({ reply: "", actions: [] });

    // Arbitrary unrelated JSON must not be treated as a silent envelope
    const unrelated = parseAiEnvelope('{"foo":"bar"}');
    expect(unrelated).toEqual({ reply: '{"foo":"bar"}', actions: [] });

    // Deterministic unmute intent detection for Admin/Owner
    expect(isUnmuteIntent("thôi nói lại đi bự ơi")).toBe(true);
    expect(isUnmuteIntent("bự ơi, anh cho phép nói chuyện lại")).toBe(true);
    expect(isUnmuteIntent("cho em nói lại rồi đó")).toBe(true);
    expect(isUnmuteIntent("được phép nói rồi bự")).toBe(true);
    expect(isUnmuteIntent("mở mồm ra đi bự")).toBe(true);
    expect(isUnmuteIntent("hết phạt rồi, trả lời đi")).toBe(true);
    expect(isUnmuteIntent("em nghĩ sao về anh công hả bự")).toBe(false);
    expect(isUnmuteIntent("trưa nay ăn gì bự ơi")).toBe(false);
  });
});

describe("parseGeminiJsonStdout", () => {
  it("extracts response even with leading and trailing CLI warning/hook lines", () => {
    const raw =
      'Warning: experimental feature\n{"response": "Chào bạn!", "stats": {}}\nHook system message: {ignored}';
    expect(parseGeminiJsonStdout(raw)).toBe("Chào bạn!");
  });
});

describe("parseAgyJsonStdout (official Antigravity CLI)", () => {
  it("extracts response and conversation_id despite warning lines", () => {
    const raw =
      'warning: minor notice\n{"conversation_id":"abc-123","status":"SUCCESS","response":"Cục Súc có mặt!"}';
    expect(parseAgyJsonStdout(raw)).toEqual({
      response: "Cục Súc có mặt!",
      conversationId: "abc-123",
    });
  });
});

describe("CliModelProvider (gemini-api fast REST mode)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("calls official Gemini REST API with x-goog-api-key and parses candidate text", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "Cục Súc nghe đây!" }] } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const provider = new CliModelProvider({
      provider: "gemini-api",
      model: "gemini-2.5-flash",
      geminiApiKey: "test-key-123",
      timeoutMs: 10_000,
      workingDir: process.cwd(),
    });

    const result = await provider.generate("Xin chào");
    expect(result.text).toBe("Cục Súc nghe đây!");
    expect(result.provider).toBe("gemini-api");
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe("extractWakePrompt & buildConversationTitle", () => {
  it("triggers when Cục Súc appears at start, middle, end, mention, or reply", () => {
    expect(extractWakePrompt("Cục Súc ơi hôm nay ăn gì?", "Cục Súc", "CucSucBot", false)).toBe(
      "Cục Súc ơi hôm nay ăn gì?",
    );
    expect(extractWakePrompt("chào mọi người đi cục súc", "Cục Súc", "CucSucBot", false)).toBe(
      "chào mọi người đi cục súc",
    );
    expect(extractWakePrompt("Nhờ Cục Súc, kiểm tra giúp anh nhé!", "Cục Súc", "CucSucBot", false)).toBe(
      "Nhờ Cục Súc, kiểm tra giúp anh nhé!",
    );
    expect(extractWakePrompt("cuc suc", "Cục Súc", "CucSucBot", false)).toBe("cuc suc");
    expect(extractWakePrompt("@CucSucBot", "Cục Súc", "CucSucBot", false)).toBe("@CucSucBot");
    expect(extractWakePrompt("Này @CucSucBot dịch giúp câu này", "Cục Súc", "CucSucBot", false)).toBe(
      "Này  dịch giúp câu này",
    );
    expect(extractWakePrompt("Giải thích kỹ hơn đi", "Cục Súc", "CucSucBot", true)).toBe(
      "Giải thích kỹ hơn đi",
    );
    expect(
      extractWakePrompt("chào mọi người đi bé na", ["Cục Súc", "Bé Na"], "CucSucBot", false),
    ).toBe("chào mọi người đi bé na");
  });

  it("ignores unrelated group messages", () => {
    expect(extractWakePrompt("Anh em đi cafe không?", "Cục Súc", "CucSucBot", false)).toBeNull();
  });

  it("formats conversation title as 'Trò chuyện với Cục Súc - {nhóm chat}'", () => {
    expect(buildConversationTitle("Cục Súc", "supergroup", "Dev Backend", "@huynhnv135")).toBe(
      "Trò chuyện với Cục Súc - Dev Backend",
    );
    expect(buildConversationTitle("Cục Súc", "private", undefined, "@huynhnv135")).toBe(
      "Trò chuyện với Cục Súc - DM @huynhnv135",
    );
  });

  it("filters out trivial noise in shouldEvaluateAmbient while keeping meaningful messages", () => {
    expect(shouldEvaluateAmbient("=]]")).toBe(false);
    expect(shouldEvaluateAmbient("haha")).toBe(false);
    expect(shouldEvaluateAmbient("ok")).toBe(false);
    expect(shouldEvaluateAmbient("😏")).toBe(false);
    expect(shouldEvaluateAmbient("https://example.com/abc")).toBe(false);
    expect(shouldEvaluateAmbient("/help")).toBe(false);
    expect(shouldEvaluateAmbient("Ủa có ai nhắc nó đâu mà nó rep Huỳnh kìa")).toBe(true);
    expect(shouldEvaluateAmbient("Anh em biết lỗi CORS này sửa sao không?")).toBe(true);
  });
});
