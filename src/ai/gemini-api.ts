import type { AiGenerationContext } from "./generation-context.js";
import { modelDeadline, ModelResponseError, postModelJson, type ModelPost } from "./model-http.js";

interface GeminiOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
}

type Part = { text: string } | { inlineData: { mimeType: string; data: string } };

/** Use the existing scoped JSON action contract in the system prompt. No provider-side tools. */
export async function generateGeminiContent(options: GeminiOptions, prompt: string, context?: AiGenerationContext,
  post: ModelPost = postModelJson): Promise<string> {
  const messages = context?.messages.length ? context.messages : [{ role: "user", content: prompt }];
  const system: Part[] = [];
  const contents: Array<{ role: "user" | "model"; parts: Part[] }> = [];
  const imageIndex = messages.findLastIndex(message => message.role === "user");
  for (const [index, message] of messages.entries()) {
    if (message.role === "system") {
      system.push({ text: message.content });
      continue;
    }
    const role = message.role === "assistant" ? "model" : "user";
    const parts: Part[] = [{ text: message.content }];
    if (index === imageIndex) {
      for (const image of context?.images ?? []) {
        parts.push({ text: `Image artifact ${image.artifactId}; source ${image.relativePath}; ${image.width}x${image.height}.` },
          { inlineData: { mimeType: image.mimeType, data: image.base64 } });
      }
    }
    const previous = contents.at(-1);
    if (previous?.role === role) previous.parts.push(...parts);
    else contents.push({ role, parts });
  }
  if (!contents.length) throw new ModelResponseError();
  if (context && ["initial", "observation"].includes(context.phase) && context.allowedActions.length) {
    system.push({ text: `Only these action types are available for this turn: ${context.allowedActions.join(", ")}. Use the JSON action envelope described above.` });
  }
  const model = options.model.replace(/^models\//, "");
  const url = `${options.baseUrl}/models/${encodeURIComponent(model)}:generateContent`;
  const data = await post(url, { "x-goog-api-key": options.apiKey }, {
    ...(system.length ? { systemInstruction: { parts: system } } : {}),
    contents,
  }, modelDeadline(options.timeoutMs, context?.signal)) as {
    candidates?: { content?: { parts?: { text?: unknown; thought?: boolean; functionCall?: unknown }[] } }[];
  };
  const parts = data?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts) || parts.some(p => p?.functionCall)) throw new ModelResponseError();
  const text = parts.filter(p => !p?.thought && typeof p?.text === "string").map(p => p.text).join("").trim();
  if (!text) throw new ModelResponseError();
  return text;
}
