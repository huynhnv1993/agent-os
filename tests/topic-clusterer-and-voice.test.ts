import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TextEmbedder } from "../src/ai/local-embedder.js";
import {
  isWhisperHallucination,
  LocalVoiceTranscriber,
} from "../src/ai/local-transcriber.js";
import {
  clusterMessagesIntoThreads,
  formatThreadsForPrompt,
} from "../src/ai/topic-clusterer.js";

const tempFiles: string[] = [];

afterEach(async () => {
  for (const f of tempFiles.splice(0, tempFiles.length)) {
    await fs.rm(f, { force: true }).catch(() => undefined);
  }
});

describe("Wave 4 — Semantic Topic Threading", () => {
  it("separates interleaved conversations into distinct semantic threads using local embeddings", async () => {
    const embedder: TextEmbedder = {
      modelId: "mock-cluster-3d",
      isReady: true,
      warmup: async () => true,
      embed: async (text: string) => {
        const t = text.toLowerCase();
        if (/(?:deploy|server|nginx|database|staging)/i.test(t)) {
          return new Float32Array([1, 0, 0]);
        }
        if (/(?:ăn trưa|lẩu|bún chả|phở|quán)/i.test(t)) {
          return new Float32Array([0, 1, 0]);
        }
        return new Float32Array([0, 0, 1]);
      },
      dispose: async () => undefined,
    };

    const messages = [
      { timestamp: "09:00", speaker: "@huynh", text: "Anh em kiểm tra deploy server staging nhé" },
      { timestamp: "09:01", speaker: "@tuan", text: "Trưa nay đi ăn bún chả hay ăn lẩu đây?" },
      { timestamp: "09:02", speaker: "@hung", text: "Đã restart nginx trên server staging rồi" },
      { timestamp: "09:03", speaker: "@cong", text: "Vote đi ăn lẩu gần quán cũ cho ấm" },
    ];

    const threads = await clusterMessagesIntoThreads(messages, embedder, {
      similarityThreshold: 0.6,
    });
    expect(threads).toHaveLength(2);
    expect(threads[0]?.messages.map((m) => m.speaker)).toEqual(["@huynh", "@hung"]);
    expect(threads[1]?.messages.map((m) => m.speaker)).toEqual(["@tuan", "@cong"]);

    const formatted = formatThreadsForPrompt(threads);
    expect(formatted).toContain("Cụm chủ đề #1");
    expect(formatted).toContain("Cụm chủ đề #2");
  });

  it("falls back cleanly to time-gap clustering when embedder is not ready", async () => {
    const messages = [
      { timestamp: "09:00", speaker: "@huynh", text: "Tin sáng 1" },
      { timestamp: "09:05", speaker: "@tuan", text: "Tin sáng 2" },
      { timestamp: "14:00", speaker: "@cong", text: "Tin chiều sau 5 tiếng" },
    ];

    const threads = await clusterMessagesIntoThreads(messages, undefined, {
      maxTimeGapMinutes: 20,
    });
    expect(threads).toHaveLength(2);
    expect(threads[0]?.messageCount).toBe(2);
    expect(threads[1]?.messageCount).toBe(1);
  });
});

describe("Wave 5 — Local Voice-to-Text Transcriber", () => {
  it("transcribes audio via injected decoder/pipeline, enforces 120s limit, and auto-disposes after idle", async () => {
    const fakeAudioPath = path.join(os.tmpdir(), `cucsuc-voice-test-${Date.now()}.ogg`);
    await fs.writeFile(fakeAudioPath, Buffer.from("fake-ogg-bytes"));
    tempFiles.push(fakeAudioPath);

    let disposedCount = 0;
    const fakePipeline = Object.assign(
      async (_audio: Float32Array) => ({ text: "  Bé Bự ơi tổng hợp giúp anh nhé  " }),
      {
        dispose: async () => {
          disposedCount += 1;
        },
      },
    );

    const transcriber = new LocalVoiceTranscriber({
      modelId: "mock-whisper-small",
      maxDurationSec: 120,
      idleDisposeMs: 40,
      decodeFn: async () => new Float32Array([0.1, -0.1, 0.2, -0.2]),
      pipelineLoader: async () => fakePipeline,
    });

    // Rejects overly long voice notes before touching ffmpeg/whisper
    await expect(transcriber.transcribeFile(fakeAudioPath, 180)).rejects.toThrow("vượt quá giới hạn");
    expect(transcriber.isReady).toBe(false);

    // Ignores 0-second accidental taps cleanly
    const zeroSec = await transcriber.transcribeFile(fakeAudioPath, 0);
    expect(zeroSec.text).toBe("");
    expect(isWhisperHallucination("Hãy subscribe cho kênh Ghiền Mì Gõ Để không bỏ lỡ những video hấp dẫn")).toBe(true);

    // Transcribes valid voice note cleanly
    const res = await transcriber.transcribeFile(fakeAudioPath, 12);
    expect(res.text).toBe("Bé Bự ơi tổng hợp giúp anh nhé");
    expect(res.model).toBe("mock-whisper-small");
    expect(transcriber.isReady).toBe(true);

    // Idle auto-dispose reclaims ONNX RAM automatically
    await new Promise((r) => setTimeout(r, 80));
    expect(transcriber.isReady).toBe(false);
    expect(disposedCount).toBe(1);
  });
});
