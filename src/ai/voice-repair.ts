import type { ChatTurn } from "./prompt-builder.js";

export interface VoiceRepairAiClient {
  generate(
    prompt: string,
    options?: {
      sessionKey?: string;
      conversationTitle?: string;
      preferProvider?: "agy" | "proxy";
      tier?: "fast" | "balanced" | "reasoning";
    },
  ): Promise<{ text: string }>;
}

export interface VoiceRepairInput {
  rawTranscript: string;
  botWakeName: string;
  botAliases?: string[] | undefined;
  memberNames?: string[] | undefined;
  recentTurns?: ChatTurn[] | undefined;
  timeoutMs?: number | undefined;
}

export interface VoiceRepairResult {
  text: string;
  repaired: boolean;
  durationMs: number;
}

const MAX_REPAIR_INPUT_CHARS = 360;
const DEFAULT_REPAIR_TIMEOUT_MS = 4_500;

/**
 * Lightweight Context-Aware STT Phonetic Repair:
 * Fixes Vietnamese homophone / tone / proper-noun recognition errors produced by local Whisper
 * (e.g. "Bựt ngay gọi em nhạc dạy" -> "Bự ơi gọi em Nhật dậy",
 * "Ngồi chú tình hụt đấy đi em" -> "Gọi chủ tịt hộ anh đi em")
 * using the group's bot aliases, member names, and last 3 chat turns BEFORE writing to memory or routing.
 *
 * Strictly guarded:
 * - Skips long dictations (>360 chars) where context repair adds latency without helping wake/names.
 * - Rejects hallucinated expansions (>1.8x length) or conversational replies.
 * - Always fails open to `rawTranscript` on timeout or error so voice is never dropped.
 */
export async function repairVoiceTranscript(
  ai: VoiceRepairAiClient | undefined,
  input: VoiceRepairInput,
): Promise<VoiceRepairResult> {
  const raw = input.rawTranscript.trim();
  if (!ai || !raw || raw.length < 3 || raw.length > MAX_REPAIR_INPUT_CHARS) {
    return { text: raw, repaired: false, durationMs: 0 };
  }

  const aliases = Array.from(
    new Set([input.botWakeName, ...(input.botAliases ?? [])].map((s) => s.trim()).filter(Boolean)),
  ).slice(0, 10);
  const members = Array.from(
    new Set((input.memberNames ?? []).map((s) => s.trim()).filter(Boolean)),
  ).slice(0, 15);
  const recentLines = (input.recentTurns ?? [])
    .slice(-3)
    .map((t) => `- ${t.speaker}: ${t.text.slice(0, 120)}`)
    .join("\n");

  const prompt = [
    "Bạn là bộ hiệu đính chính tả & đồng âm tiếng Việt cho bản nhận dạng giọng nói (Speech-to-Text).",
    "NHIỆM VỤ: Chỉ sửa các từ bị nghe nhầm âm/sai dấu/sai tên riêng sao cho đúng câu người nói định nói, dựa theo tên bot, tên thành viên và 3 câu gần nhất.",
    "QUY TẮC TUYỆT ĐỐI:",
    "1. CHỈ trả về DUY NHẤT 1 dòng là câu đã hiệu đính (KHÔNG giải thích, KHÔNG ngoặc kép, KHÔNG trả lời người dùng).",
    "2. Nếu bản gốc đã hợp lý hoặc không chắc từ bị nhầm, GIỮ NGUYÊN bản gốc.",
    "3. TUYỆT ĐỐI KHÔNG tự bịa thêm ý mới hoặc biến đổi câu thành câu trả lời.",
    "",
    `Tên/biệt danh bot: ${aliases.join(", ")}`,
    ...(members.length > 0 ? [`Tên/biệt danh thành viên nhóm: ${members.join(", ")}`] : []),
    ...(recentLines ? ["3 tin nhắn gần nhất trong nhóm:", recentLines] : []),
    "",
    `Bản nhận dạng thô cần hiệu đính: ${raw}`,
  ].join("\n");

  const started = Date.now();
  const timeoutMs = input.timeoutMs ?? DEFAULT_REPAIR_TIMEOUT_MS;

  try {
    const res = await Promise.race([
      ai.generate(prompt, { tier: "fast" }),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("voice_repair_timeout")), timeoutMs);
        timer.unref?.();
      }),
    ]);

    const cleaned = res.text
      .trim()
      .split(/\r?\n/)[0]!
      .replace(/^["'`“”«»]+|["'`“”«»]+$/g, "")
      .replace(/^(?:Bản hiệu đính|Kết quả|Sửa thành)\s*:\s*/i, "")
      .trim();

    if (
      !cleaned ||
      cleaned.length > Math.max(raw.length * 1.8, raw.length + 35) ||
      cleaned.length < Math.max(2, Math.floor(raw.length * 0.45))
    ) {
      return { text: raw, repaired: false, durationMs: Date.now() - started };
    }

    return {
      text: cleaned,
      repaired: cleaned !== raw,
      durationMs: Date.now() - started,
    };
  } catch {
    return { text: raw, repaired: false, durationMs: Date.now() - started };
  }
}
