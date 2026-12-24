import { OperationHttpError } from "./operation-capability.js";

export interface AgyBridgeClientOptions {
  baseUrl: string;
  token?: string | undefined;
  timeoutMs?: number | undefined;
}

export interface AgyBridgeImageResponse {
  buffer: Buffer;
  mimeType: string;
  durationMs: number;
}

/**
 * Authenticated HTTP client inside Docker/client mode to invoke a host-side
 * Antigravity CLI bridge (`npm run host-bridge` on Windows/macOS).
 */
export class AgyBridgeClient {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly timeoutMs: number;

  constructor(options: AgyBridgeClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? 120_000;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    return headers;
  }

  public async health(): Promise<{ ok: boolean; workers?: number; model?: string }> {
    const res = await fetch(`${this.baseUrl}/health`, {
      headers: this.buildHeaders(),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return { ok: false };
    return (await res.json()) as { ok: boolean; workers?: number; model?: string };
  }

  public async generate(
    prompt: string,
    options?: { sessionKey?: string | undefined; conversationTitle?: string | undefined },
  ): Promise<{ text: string; durationMs: number }> {
    const start = Date.now();
    const res = await fetch(`${this.baseUrl}/v1/generate`, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({
        prompt,
        sessionKey: options?.sessionKey,
        conversationTitle: options?.conversationTitle,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`AGY Bridge trả về lỗi HTTP ${res.status}${errText ? `: ${errText.slice(0, 180)}` : ""}`);
    }

    const payload = (await res.json()) as { text?: string; durationMs?: number };
    return {
      text: (payload.text ?? "").trim() || "(AGY Bridge không trả về nội dung.)",
      durationMs: typeof payload.durationMs === "number" ? payload.durationMs : Date.now() - start,
    };
  }

  public async resetSession(sessionKey: string): Promise<void> {
    await fetch(`${this.baseUrl}/v1/session/reset`, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({ sessionKey }),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
  }

  public async generateImage(
    prompt: string,
    style: "photo" | "raw" = "photo",
  ): Promise<AgyBridgeImageResponse> {
    const start = Date.now();
    const res = await fetch(`${this.baseUrl}/v1/image/generate`, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({ prompt, style }),
      signal: AbortSignal.timeout(Math.max(this.timeoutMs, 120_000)),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new OperationHttpError(res.status, `AGY Bridge image error HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const payload = (await res.json()) as { imageBase64?: string; mimeType?: string; durationMs?: number };
    if (!payload.imageBase64) {
      throw new Error("AGY Bridge không trả về dữ liệu ảnh.");
    }
    return {
      buffer: Buffer.from(payload.imageBase64, "base64"),
      mimeType: payload.mimeType || "image/png",
      durationMs: typeof payload.durationMs === "number" ? payload.durationMs : Date.now() - start,
    };
  }

  public async editImage(
    sourceBuffer: Buffer,
    ext: string,
    prompt: string,
  ): Promise<AgyBridgeImageResponse> {
    const start = Date.now();
    const res = await fetch(`${this.baseUrl}/v1/image/edit`, {
      method: "POST",
      headers: this.buildHeaders(),
      body: JSON.stringify({
        imageBase64: sourceBuffer.toString("base64"),
        ext,
        prompt,
      }),
      signal: AbortSignal.timeout(Math.max(this.timeoutMs, 120_000)),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new OperationHttpError(res.status, `AGY Bridge image-edit error HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }
    const payload = (await res.json()) as { imageBase64?: string; mimeType?: string; durationMs?: number };
    if (!payload.imageBase64) {
      throw new Error("AGY Bridge không trả về dữ liệu ảnh đã chỉnh sửa.");
    }
    return {
      buffer: Buffer.from(payload.imageBase64, "base64"),
      mimeType: payload.mimeType || "image/png",
      durationMs: typeof payload.durationMs === "number" ? payload.durationMs : Date.now() - start,
    };
  }
}
