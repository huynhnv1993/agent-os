export interface ClaudeApiOptions {
  baseUrl?: string | undefined;
  apiKey: string;
  model: string;
  timeoutMs?: number | undefined;
}

export interface ClaudeApiResult {
  text: string;
  model: string;
  durationMs: number;
}

export const ANTHROPIC_API_BASE = "https://api.anthropic.com";

/**
 * Lightweight Anthropic Messages API provider (`/v1/messages`) for `claude-api`
 * configured from the Web Admin Console or environment.
 */
export class ClaudeApiProvider {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;

  constructor(options: ClaudeApiOptions) {
    this.baseUrl = (options.baseUrl || ANTHROPIC_API_BASE).replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  public async generate(prompt: string): Promise<ClaudeApiResult> {
    const start = Date.now();
    const endpoint = this.baseUrl.endsWith("/v1")
      ? `${this.baseUrl}/messages`
      : `${this.baseUrl}/v1/messages`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 4096,
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      console.warn(`[ClaudeApiProvider] HTTP ${response.status}:`, errBody.slice(0, 300));
      throw new Error(`Claude API trả về lỗi HTTP ${response.status}.`);
    }

    const payload = (await response.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = (payload.content ?? [])
      .filter((part) => part.type === "text" && typeof part.text === "string")
      .map((part) => part.text ?? "")
      .join("")
      .trim();

    return {
      text: text || "(Claude API không trả về nội dung.)",
      model: this.model,
      durationMs: Date.now() - start,
    };
  }
}
