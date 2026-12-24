import { z } from "zod";
import { aiActionSchema } from "./action-schema.js";
import type { AiGenerationContext } from "./generation-context.js";
import { modelDeadline, ModelResponseError, postModelJson, type ModelPost } from "./model-http.js";

export interface OpenAiChatOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number | undefined;
  post?: ModelPost | undefined;
}

export interface OpenAiChatResult {
  text: string;
  model: string;
  durationMs: number;
}

const nativeToolSchemas = new Map(aiActionSchema.options.map((schema) => {
  const name = schema.shape.type.value;
  const parameterShape = Object.fromEntries(Object.entries(schema.shape).filter(([key]) => key !== "type"));
  const parameters = z.toJSONSchema(z.object(parameterShape), { io: "input", target: "draft-7" });
  delete parameters.$schema;
  return [name, {
    type: "function" as const,
    function: { name, description: schema.description ?? name.replaceAll("_", " "), parameters },
  }] as const;
}));

/**
 * Lightweight OpenAI-compatible Chat Completions provider (works with
 * proxy.example.com `gpt-6-astra` or official `api.openai.com`) used for
 * automatic failover when `agy` is overloaded or for per-group `/model proxy`.
 */
export class OpenAiCompatibleChatProvider {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly post: ModelPost;

  constructor(options: OpenAiChatOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.timeoutMs = options.timeoutMs ?? 45_000;
    this.post = options.post ?? postModelJson;
  }

  public get modelName(): string {
    return this.model;
  }

  public async generate(prompt: string, context?: AiGenerationContext): Promise<OpenAiChatResult> {
    const start = Date.now();
    const sourceMessages = context?.messages ?? [{ role: "user", content: prompt }];
    const imageMessageIndex = sourceMessages.findLastIndex((message) => message.role === "user");
    const messages = sourceMessages.map((message, index) => index === imageMessageIndex && context?.images?.length
      ? { ...message, content: [{ type: "text", text: message.content }, ...context.images.flatMap((image) => [
          { type: "text", text: `Image artifact ${image.artifactId}; source ${image.relativePath}; ${image.width}x${image.height}.` },
          { type: "image_url", image_url: { url: `data:${image.mimeType};base64,${image.base64}` } },
        ])] }
      : message);
    const bodyPayload: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: 0.7,
    };
    const allowedActions = context?.phase === "initial" || context?.phase === "observation" ? context.allowedActions : [];
    const tools = allowedActions.map((name) => nativeToolSchemas.get(name)).filter((tool) => tool !== undefined);
    if (tools.length > 0) {
      bodyPayload.tools = tools;
      bodyPayload.tool_choice = "auto";
    }
    const payload = await this.post(`${this.baseUrl}/chat/completions`, { Authorization: `Bearer ${this.apiKey}` },
      bodyPayload, modelDeadline(this.timeoutMs, context?.signal)) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }> | null;
          tool_calls?: Array<{
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };

    const msg = payload?.choices?.[0]?.message;
    if (!msg || (!tools.length && msg.tool_calls?.length)) throw new ModelResponseError();
    const rawContent = msg?.content;
    let text = "";
    if (typeof rawContent === "string") {
      text = rawContent.trim();
    } else if (Array.isArray(rawContent)) {
      text = rawContent
        .map((part) => (typeof part.text === "string" ? part.text : ""))
        .join("")
        .trim();
    }

    const toolCalls = msg?.tool_calls ?? [];
    if (toolCalls.length > 0) {
      const actions: Array<Record<string, unknown>> = [];
      for (const tc of toolCalls) {
        const name = tc.function?.name?.trim();
        if (!name) continue;
        try {
          const args = JSON.parse(tc.function?.arguments || "{}") as Record<string, unknown>;
          actions.push({ ...args, type: name });
        } catch {
          actions.push({ type: name });
        }
      }

      if (actions.length > 0) {
        return {
          text: JSON.stringify({ reply: text, actions }),
          model: this.model,
          durationMs: Date.now() - start,
        };
      }
    }

    if (!text) throw new ModelResponseError();
    return {
      text,
      model: this.model,
      durationMs: Date.now() - start,
    };
  }
}
