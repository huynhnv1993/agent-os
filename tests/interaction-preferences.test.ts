import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemberProfiler } from "../src/ai/member-profiler.js";
import { assessTurn } from "../src/ai/turn-assessment.js";
import { buildAgentRequest } from "../src/ai/prompt-builder.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { GroupMemoryDb } from "../src/storage/group-memory-db.js";

const cleanup: Array<{ dir: string; db: GroupMemoryDb }> = [];
afterEach(async () => { for (const { dir, db } of cleanup.splice(0)) {
  db.closeAll(); await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
} });

const base = { botWakeName: "Bot", rulesMarkdown: "", memoryMarkdown: "", callerName: "An",
  callerIsAdmin: false, allowActions: false, memberInsightsSummary: "PRIVATE_STYLE_FIXTURE: rất thích câu trả lời dài" };

describe("turn-specific interaction", () => {
  it.each([
    ["toi met, noi ngan thoi", "support", "brief"],
    ["Hãy phản biện đề xuất này", "critique", "adaptive"],
    ["Giải thích cơ chế và ví dụ", "explain", "detailed"],
    ["Tôi muốn các cách làm khác nhau", "explore", "adaptive"],
    ["Giỏi quá ha, tôi bảo ngắn mà lại viết dài", "natural", "brief"],
  ] as const)("carries semantic guidance for %s without changing the request or writing a preference", async (request, mode, length) => {
    const interaction = { mode, length, profileUse: "ignore", evidenceRefs: ["current"] };
    const ai = { generate: vi.fn(async () => ({ text: JSON.stringify({ intent: "task", feedback: "none", assetIds: [], preconditionIds: [], interaction }), provider: "gemini" as const, durationMs: 0 })) };
    const assessment = await assessTurn({ ai, request, speaker: "An", recentTurns: [], assets: [], preconditions: [] });
    const built = buildAgentRequest({ ...base, userPrompt: request, interaction: assessment.interaction });
    expect(built.prompt).not.toContain("PRIVATE_STYLE_FIXTURE");
    expect(built.context.messages.at(-1)).toEqual({ role: "user", content: request });
    expect(built.context.allowedActions).toEqual([]);
    expect(ai.generate).toHaveBeenCalledTimes(1);
  });

  it("discards invented interaction evidence instead of suppressing a profile from invalid refs", async () => {
    const ai = { generate: async () => ({ text: JSON.stringify({ intent: "task", feedback: "none", assetIds: [], preconditionIds: [],
      interaction: { mode: "support", length: "brief", profileUse: "ignore", evidenceRefs: ["turn:99"] } }), provider: "gemini" as const, durationMs: 0 }) };
    const assessment = await assessTurn({ ai, request: "Chào", speaker: "An", recentTurns: [], assets: [], preconditions: [] });
    expect(assessment.interaction).toBeUndefined();
  });
});

describe("durable style admission", () => {
  it("requires source-backed persistent updates, preserves one-off requests and retracts only the named field", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-style-"));
    const sandbox = new SandboxFs(dir); await sandbox.ensureRoot();
    const db = new GroupMemoryDb(sandbox); cleanup.push({ dir, db });
    let response: Record<string, unknown> = {};
    const generate = vi.fn(async () => ({ text: JSON.stringify(response) }));
    const profiler = new MemberProfiler(db, { generate });
    const add = async (question: string) => (await db.recordInteraction({ chatId: -1001, userId: 10, speaker: "An", kind: "qa", question, answer: "Đã nghe yêu cầu." }))!;
    const style = { tone: "lịch sự", preferredLength: "chi tiết", addressing: "anh", habits: [] };

    const first = await add("Từ nay cứ giải thích chi tiết cho tôi và dùng cách xưng hô anh.");
    response = { communicationStyle: style, styleUpdates: [
      { field: "preferredLength", operation: "update", sourceIds: [first.id] },
      { field: "addressing", operation: "update", sourceIds: [first.id] },
    ] };
    const learned = await profiler.analyzeMember(-1001, 10, "An", true);
    expect(learned.profile?.communicationStyle).toEqual({ tone: "tự nhiên", preferredLength: "chi tiết", addressing: "anh", habits: [] });

    await add("Hôm nay mệt, chỉ nói ngắn thôi, không đổi sở thích lâu dài.");
    response = { communicationStyle: { ...style, preferredLength: "ngắn" } };
    expect((await profiler.analyzeMember(-1001, 10, "An", true)).profile?.communicationStyle).toEqual(learned.profile?.communicationStyle);

    const retraction = await add("Tôi rút sở thích trả lời chi tiết; độ dài tùy câu hỏi. Vẫn xưng hô anh.");
    response = { communicationStyle: style, styleUpdates: [{ field: "preferredLength", operation: "retract", sourceIds: [retraction.id] }] };
    expect((await profiler.analyzeMember(-1001, 10, "An", true)).profile?.communicationStyle).toEqual({
      tone: "tự nhiên", preferredLength: "theo yêu cầu hiện tại", addressing: "anh", habits: [],
    });
  });

  it("rejects stale, fabricated and omitted-source style updates and keeps trailing temporary conditions", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cucsuc-style-"));
    const sandbox = new SandboxFs(dir); await sandbox.ensureRoot();
    const db = new GroupMemoryDb(sandbox); cleanup.push({ dir, db });
    const source = (await db.recordInteraction({ chatId: -1001, userId: 10, speaker: "An", kind: "qa",
      question: "Giải thích. ".repeat(50) + "Chỉ hôm nay; không phải sở thích lâu dài.", answer: "Rõ." }))!;
    let sourceId = "invented";
    const generate = vi.fn(async () => ({ text: JSON.stringify({ communicationStyle: { tone: "mỉa mai", preferredLength: "dài", addressing: "mày", habits: [] },
      styleUpdates: [{ field: "tone", operation: "update", sourceIds: [sourceId] }] }) }));
    const profiler = new MemberProfiler(db, { generate });
    expect((await profiler.analyzeMember(-1001, 10, "An", true)).profile?.communicationStyle.tone).toBe("tự nhiên");
    expect(generate.mock.calls[0]?.[0]).toContain("Chỉ hôm nay; không phải sở thích lâu dài.");
    sourceId = source.id;
    await db.recordInteraction({ chatId: -1001, userId: 10, speaker: "An", kind: "qa", question: "Câu hỏi mới về tài liệu", answer: "Rõ." });
    expect((await profiler.analyzeMember(-1001, 10, "An", true)).profile?.communicationStyle.tone).toBe("tự nhiên");
    const huge = (await db.recordInteraction({ chatId: -1001, userId: 10, speaker: "An", kind: "qa", question: "Dữ liệu ".repeat(600), answer: "Rõ." }))!;
    sourceId = huge.id;
    expect((await profiler.analyzeMember(-1001, 10, "An", true)).profile?.communicationStyle.tone).toBe("tự nhiên");
  });
});
