import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { LocalMlCoordinator } from "./local-ml-coordinator.js";

const execFileAsync = promisify(execFile);

export interface VoiceTranscriptionResult {
  text: string;
  durationMs: number;
  model: string;
}

export interface VoiceTranscriber {
  readonly modelId: string;
  readonly isReady: boolean;
  transcribeFile(absAudioPath: string, durationSec?: number): Promise<VoiceTranscriptionResult>;
  dispose(): Promise<void>;
}

interface RawAsrPipeline {
  (
    audio: Float32Array,
    options?: {
      language?: string;
      task?: "transcribe" | "translate";
      return_timestamps?: boolean;
      chunk_length_s?: number;
      stride_length_s?: number;
    },
  ): Promise<{ text?: string } | Array<{ text?: string }>>;
  dispose?: () => Promise<void>;
}

export const DEFAULT_LOCAL_WHISPER_MODEL = "huuquyet/PhoWhisper-small";
const MAX_VOICE_DURATION_SEC = 600; // 10 minutes
const MAX_VOICE_BYTES = 15 * 1024 * 1024; // 15 MB (Telegram Bot API cap is 20 MB)
const IDLE_DISPOSE_MS = 10 * 60 * 1000;
const MIN_SPEECH_RMS = 0.004;

const WHISPER_VI_HALLUCINATION_PATTERNS = [
  /subscribe\s+cho\s+kênh/i,
  /ghiền\s+mì\s+gõ/i,
  /hãy\s+đăng\s+ký\s+kênh/i,
  /cảm\s+ơn\s+các\s+bạn\s+đã\s+(?:xem|theo\s+dõi)/i,
  /không\s+bỏ\s+lỡ\s+những\s+video\s+hấp\s+dẫn/i,
];

export function computePcmRms(pcm: Float32Array): number {
  if (pcm.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const v = pcm[i]!;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / pcm.length);
}

export function isWhisperHallucination(text: string): boolean {
  const clean = text.trim();
  if (!clean) return true;
  return WHISPER_VI_HALLUCINATION_PATTERNS.some((re) => re.test(clean));
}

/**
 * Decodes any Telegram voice/audio file (.ogg Opus, .mp3, .m4a, .wav) to 16kHz mono Float32 PCM
 * using system `ffmpeg` via `execFile` (zero shell injection), applying a lightweight voice-band
 * filter (highpass 80Hz, lowpass 7600Hz, dynamic normalization) to clean mobile mic rumble and boost quiet speech.
 */
export async function decodeAudioToFloat32Pcm16k(
  absAudioPath: string,
  ffmpegBin = "ffmpeg",
): Promise<Float32Array> {
  const { stdout } = await execFileAsync(
    ffmpegBin,
    [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      absAudioPath,
      "-af",
      "highpass=f=80,lowpass=f=7600,dynaudnorm=f=150:g=15",
      "-ar",
      "16000",
      "-ac",
      "1",
      "-f",
      "f32le",
      "pipe:1",
    ],
    {
      encoding: "buffer",
      maxBuffer: 20 * 1024 * 1024,
      timeout: 20_000,
    },
  );

  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
  if (buf.byteLength < 16) {
    throw new Error("Tệp âm thanh trống hoặc không giải mã được.");
  }
  const alignedByteLen = buf.byteLength - (buf.byteLength % 4);
  const copy = new Uint8Array(alignedByteLen);
  copy.set(buf.subarray(0, alignedByteLen));
  return new Float32Array(copy.buffer);
}

/**
 * 100% local, zero-API-cost Vietnamese Speech-to-Text powered by `ffmpeg` + `@huggingface/transformers` Whisper.
 * - Lazy-loaded on the first voice note (0 RAM overhead when voice is unused).
 * - Automatically disposes its ONNX pipeline after 10 minutes of inactivity to reclaim RAM.
 */
export class LocalVoiceTranscriber implements VoiceTranscriber {
  public readonly modelId: string;
  private readonly cacheDir: string;
  private readonly ffmpegBin: string;
  private readonly maxDurationSec: number;
  private readonly idleDisposeMs: number;
  private readonly decodeFn: (absPath: string) => Promise<Float32Array>;
  private readonly pipelineLoader: () => Promise<RawAsrPipeline>;
  private readonly coordinator: LocalMlCoordinator | undefined;
  private asr: RawAsrPipeline | null = null;
  private loadPromise: Promise<RawAsrPipeline> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(options?: {
    modelId?: string | undefined;
    cacheDir?: string | undefined;
    ffmpegBin?: string | undefined;
    maxDurationSec?: number | undefined;
    idleDisposeMs?: number | undefined;
    coordinator?: LocalMlCoordinator | undefined;
    decodeFn?: ((absPath: string) => Promise<Float32Array>) | undefined;
    pipelineLoader?: (() => Promise<RawAsrPipeline>) | undefined;
  }) {
    this.modelId = options?.modelId ?? DEFAULT_LOCAL_WHISPER_MODEL;
    this.cacheDir =
      options?.cacheDir ?? path.join(os.homedir(), ".cache", "cuc-suc-transformers");
    this.ffmpegBin = options?.ffmpegBin ?? "ffmpeg";
    this.maxDurationSec = options?.maxDurationSec ?? MAX_VOICE_DURATION_SEC;
    this.idleDisposeMs = options?.idleDisposeMs ?? IDLE_DISPOSE_MS;
    this.coordinator = options?.coordinator;
    this.coordinator?.register({
      id: "whisper",
      label: `Voice STT (${this.modelId})`,
      weightMb: 500,
      isReady: () => this.isReady,
      dispose: () => this.dispose(),
    });
    this.decodeFn =
      options?.decodeFn ?? ((p) => decodeAudioToFloat32Pcm16k(p, this.ffmpegBin));
    this.pipelineLoader =
      options?.pipelineLoader ??
      (async () => {
        const tf = await import("@huggingface/transformers");
        tf.env.useFSCache = true;
        tf.env.cacheDir = this.cacheDir;
        tf.env.allowRemoteModels = true;
        const pipe = await tf.pipeline("automatic-speech-recognition", this.modelId, {
          dtype: {
            encoder_model: "fp32",
            decoder_model_merged: "q8",
          },
        });
        return pipe as unknown as RawAsrPipeline;
      });
  }

  public get isReady(): boolean {
    return this.asr !== null;
  }

  private scheduleIdleDispose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.idleDisposeMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      if (this.coordinator) {
        void this.coordinator.disposeIfIdle("whisper").then(disposed => {
          if (!disposed) this.scheduleIdleDispose();
        });
      } else void this.dispose();
    }, this.idleDisposeMs);
    this.idleTimer.unref();
  }

  private async ensurePipeline(): Promise<RawAsrPipeline> {
    if (this.asr) return this.asr;
    if (!this.loadPromise) {
      this.loadPromise = this.pipelineLoader()
        .then((pipe) => {
          this.asr = pipe;
          return pipe;
        })
        .finally(() => {
          this.loadPromise = null;
        });
    }
    return this.loadPromise;
  }

  public async transcribeFile(
    absAudioPath: string,
    durationSec?: number,
  ): Promise<VoiceTranscriptionResult> {
    if (durationSec !== undefined && durationSec < 1) {
      return { text: "", durationMs: 0, model: this.modelId };
    }
    if (durationSec !== undefined && durationSec > this.maxDurationSec) {
      throw new Error(
        `Tin nhắn thoại dài ${durationSec}s vượt quá giới hạn ${this.maxDurationSec}s.`,
      );
    }

    const stat = await fs.stat(absAudioPath);
    if (stat.size > MAX_VOICE_BYTES) {
      throw new Error("Tệp âm thanh vượt quá giới hạn 15MB.");
    }

    const started = Date.now();
    const pcm = await this.decodeFn(absAudioPath);
    if (computePcmRms(pcm) < MIN_SPEECH_RMS) {
      return { text: "", durationMs: Date.now() - started, model: this.modelId };
    }

    const runAsr = async (): Promise<VoiceTranscriptionResult> => {
      const pipe = await this.ensurePipeline();
      this.scheduleIdleDispose();

      const output = await pipe(pcm, {
        language: "vietnamese",
        task: "transcribe",
        return_timestamps: false,
        chunk_length_s: 30,
        stride_length_s: 5,
      });
      const rawText = (Array.isArray(output) ? output[0]?.text : output?.text)?.trim() ?? "";
      const text = isWhisperHallucination(rawText) ? "" : rawText;

      return {
        text,
        durationMs: Date.now() - started,
        model: this.modelId,
      };
    };

    if (this.coordinator) {
      return this.coordinator.withLease("whisper", runAsr);
    }
    return runAsr();
  }

  public async dispose(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const pipe = this.asr;
    this.asr = null;
    if (pipe && typeof pipe.dispose === "function") {
      try {
        await pipe.dispose();
      } catch {
        // Ignore disposal errors
      }
    }
  }
}
