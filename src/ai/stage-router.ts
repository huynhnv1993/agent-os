import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ANTHROPIC_API_BASE, ClaudeApiProvider } from "./claude-api-provider.js";
import { GEMINI_API_BASE, modelApiRoot, postConfiguredModel } from "./model-http.js";
import { OpenAiCompatibleChatProvider } from "./openai-chat-provider.js";
import { AgyBridgeClient } from "./agy-bridge-client.js";

export const STAGE_IDS = [
  "chat_primary",
  "fast_assessment",
  "background_intel",
  "workflow",
] as const;
export type StageId = (typeof STAGE_IDS)[number];

export const STAGE_LABELS: Record<StageId, { title: string; desc: string }> = {
  chat_primary: {
    title: "Trả lời chính & ReAct",
    desc: "Xử lý hội thoại nhóm, gọi tool, phân tích sâu.",
  },
  fast_assessment: {
    title: "Phân loại & Đánh giá nhanh",
    desc: "Tier fast, đánh giá lượt, rewrite truy vấn.",
  },
  background_intel: {
    title: "Tác vụ nền (Intel)",
    desc: "MemberProfiler, Auto-Summary, Consolidator.",
  },
  workflow: {
    title: "Quy trình (Workflow)",
    desc: "Chạy các bước tự động trong tab Quy trình.",
  },
};

export const STAGE_PROVIDER_IDS = [
  "agy-bridge",
  "claude-bridge",
  "codex-bridge",
  "openai-compatible",
  "gemini-api",
  "gemini-proxy",
  "claude-api",
] as const;
export type StageProviderId = (typeof STAGE_PROVIDER_IDS)[number];

const providerEntrySchema = z.object({
  id: z.enum(STAGE_PROVIDER_IDS),
  label: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  model: z.string().trim().min(1).max(180),
  baseUrl: z.string().trim().max(512).optional(),
});

const stageRouteSchema = z.object({
  primaryId: z.enum(STAGE_PROVIDER_IDS),
  fallbackId: z.union([z.enum(STAGE_PROVIDER_IDS), z.literal("")]).optional(),
});

export const stageRoutingConfigSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  providers: z.array(providerEntrySchema).min(1).max(STAGE_PROVIDER_IDS.length),
  stages: z.object({
    chat_primary: stageRouteSchema,
    fast_assessment: stageRouteSchema,
    background_intel: stageRouteSchema,
    workflow: stageRouteSchema,
  }),
});

export type StageRoutingConfig = z.infer<typeof stageRoutingConfigSchema>;

export interface StageProviderView {
  id: StageProviderId;
  label: string;
  enabled: boolean;
  model: string;
  baseUrl: string;
  configured: boolean;
  sourceHint: string;
}

export function defaultStageRoutingConfig(): StageRoutingConfig {
  const envBridgeUrl = process.env.AGY_BRIDGE_URL || "http://host.docker.internal:18923";
  const envOpenAiUrl = process.env.OPENAI_BASE_URL || "https://api.openai.com/v1";
  const envOpenAiModel = process.env.OPENAI_CHAT_MODEL || "gpt-5.6-sol";
  const envPrimaryModel = process.env.AI_CLI_MODEL || "gemini-4-hydrogen-low";
  return {
    version: 1,
    enabled: false,
    providers: [
      { id: "agy-bridge", label: "Antigravity Bridge (Host)", enabled: true, model: envPrimaryModel, baseUrl: envBridgeUrl },
      { id: "claude-bridge", label: "Claude Bridge (Host)", enabled: true, model: "sonnet", baseUrl: envBridgeUrl },
      { id: "codex-bridge", label: "Codex Bridge (Host)", enabled: true, model: "default", baseUrl: envBridgeUrl },
      { id: "openai-compatible", label: "OpenAI-Compatible / Proxy", enabled: Boolean(process.env.OPENAI_API_KEY), model: envOpenAiModel, baseUrl: envOpenAiUrl },
      { id: "gemini-api", label: "Gemini API (Google)", enabled: Boolean(process.env.GEMINI_API_KEY), model: "gemini-2.5-flash", baseUrl: GEMINI_API_BASE },
      { id: "gemini-proxy", label: "Gemini Proxy", enabled: false, model: "gemini-2.5-flash", baseUrl: "" },
      { id: "claude-api", label: "Claude API (Anthropic)", enabled: Boolean(process.env.ANTHROPIC_API_KEY), model: "claude-sonnet-4-5", baseUrl: ANTHROPIC_API_BASE },
    ],
    stages: {
      chat_primary: { primaryId: "agy-bridge", fallbackId: "claude-bridge" },
      fast_assessment: { primaryId: "agy-bridge", fallbackId: "openai-compatible" },
      background_intel: { primaryId: "agy-bridge", fallbackId: "" },
      workflow: { primaryId: "claude-bridge", fallbackId: "agy-bridge" },
    },
  };
}

export function getStageRoutingFilePath(sandboxRoot?: string): string {
  const root = sandboxRoot || process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
  return path.join(root, ".bot", "provider-routing.json");
}

let cachedPath = "";
let cachedMtimeMs = -1;
let cachedConfig: StageRoutingConfig | null = null;

export function loadStageRoutingConfig(sandboxRoot?: string): StageRoutingConfig {
  const filePath = getStageRoutingFilePath(sandboxRoot);
  try {
    const stat = fs.statSync(filePath);
    if (cachedPath === filePath && cachedMtimeMs === stat.mtimeMs && cachedConfig) {
      return cachedConfig;
    }
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    const parsed = stageRoutingConfigSchema.safeParse(raw);
    if (parsed.success) {
      const defaults = defaultStageRoutingConfig();
      const existingIds = new Set(parsed.data.providers.map((p) => p.id));
      const missingProviders = defaults.providers.filter((p) => !existingIds.has(p.id));
      const merged: StageRoutingConfig = missingProviders.length > 0
        ? { ...parsed.data, providers: [...parsed.data.providers, ...missingProviders] }
        : parsed.data;
      cachedPath = filePath;
      cachedMtimeMs = stat.mtimeMs;
      cachedConfig = merged;
      return merged;
    }
  } catch {
    // Missing or unreadable file -> fall back to default (disabled).
  }
  return defaultStageRoutingConfig();
}

export function saveStageRoutingConfig(config: StageRoutingConfig, sandboxRoot?: string): StageRoutingConfig {
  const parsed = stageRoutingConfigSchema.parse(config);
  const filePath = getStageRoutingFilePath(sandboxRoot);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(parsed, null, 2), "utf8");
  fs.renameSync(tmpPath, filePath);
  try {
    cachedMtimeMs = fs.statSync(filePath).mtimeMs;
    cachedPath = filePath;
    cachedConfig = parsed;
  } catch {
    cachedConfig = null;
  }
  return parsed;
}

export function buildStageRoutingView(sandboxRoot?: string): {
  config: StageRoutingConfig;
  providers: StageProviderView[];
  stages: Array<{ id: StageId; title: string; desc: string; primaryId: StageProviderId; fallbackId: StageProviderId | "" }>;
} {
  const config = loadStageRoutingConfig(sandboxRoot);
  const providers: StageProviderView[] = config.providers.map((p) => {
    const hasBridgeUrl = Boolean(p.baseUrl || process.env.AGY_BRIDGE_URL);
    const configured =
      p.id === "agy-bridge" || p.id === "claude-bridge" || p.id === "codex-bridge"
        ? hasBridgeUrl
        : p.id === "openai-compatible"
          ? Boolean(process.env.OPENAI_API_KEY && (p.baseUrl || process.env.OPENAI_BASE_URL))
          : p.id === "gemini-api"
            ? Boolean(process.env.GEMINI_API_KEY)
            : p.id === "gemini-proxy"
              ? Boolean(process.env.GEMINI_API_KEY && p.baseUrl)
              : Boolean(process.env.ANTHROPIC_API_KEY);
    const sourceHint =
      p.id === "agy-bridge" || p.id === "claude-bridge" || p.id === "codex-bridge"
        ? "Host Bridge (không cần API key)"
        : p.id === "openai-compatible"
          ? (process.env.OPENAI_API_KEY ? "Có OPENAI_API_KEY" : "Thiếu OPENAI_API_KEY")
          : p.id === "claude-api"
            ? (process.env.ANTHROPIC_API_KEY ? "Có ANTHROPIC_API_KEY" : "Thiếu ANTHROPIC_API_KEY")
            : (process.env.GEMINI_API_KEY ? "Có GEMINI_API_KEY" : "Thiếu GEMINI_API_KEY");
    return {
      id: p.id,
      label: p.label,
      enabled: p.enabled,
      model: p.model,
      baseUrl: p.baseUrl ?? "",
      configured,
      sourceHint,
    };
  });
  const stages = STAGE_IDS.map((id) => ({
    id,
    title: STAGE_LABELS[id].title,
    desc: STAGE_LABELS[id].desc,
    primaryId: config.stages[id].primaryId,
    fallbackId: config.stages[id].fallbackId ?? "",
  }));
  return { config, providers, stages };
}

export function resolveStageId(options?: {
  sessionKey?: string | undefined;
  tier?: "fast" | "balanced" | "reasoning" | undefined;
}): StageId {
  const key = options?.sessionKey ?? "";
  if (key.startsWith("workflow:")) return "workflow";
  if (
    key.startsWith("internal:profile") ||
    key.startsWith("internal:summary") ||
    key.startsWith("internal:consolidat") ||
    key.startsWith("internal:member")
  ) {
    return "background_intel";
  }
  if (options?.tier === "fast") return "fast_assessment";
  return "chat_primary";
}

export async function invokeStageProvider(
  entry: StageRoutingConfig["providers"][number],
  prompt: string,
  options: {
    sessionKey?: string | undefined;
    conversationTitle?: string | undefined;
    timeoutMs: number;
  },
): Promise<{ text: string; providerLabel: string; durationMs: number }> {
  const start = Date.now();
  const baseUrl = (entry.baseUrl || "").replace(/\/+$/, "");

  if (entry.id === "agy-bridge") {
    const client = new AgyBridgeClient({
      baseUrl: baseUrl || process.env.AGY_BRIDGE_URL || "http://host.docker.internal:18923",
      token: process.env.AGY_BRIDGE_TOKEN,
      timeoutMs: options.timeoutMs,
    });
    const out = await client.generate(prompt, {
      sessionKey: options.sessionKey,
      conversationTitle: options.conversationTitle,
    });
    return { text: out.text, providerLabel: "agy-bridge", durationMs: out.durationMs };
  }

  if (entry.id === "claude-bridge" || entry.id === "codex-bridge") {
    const bridgeProvider = entry.id === "codex-bridge" ? "codex" : "claude";
    const bridgeLabel = entry.id === "codex-bridge" ? "Codex Bridge" : "Claude Bridge";
    const bridgeUrl = baseUrl || process.env.AGY_BRIDGE_URL || "http://host.docker.internal:18923";
    const token = process.env.AGY_BRIDGE_TOKEN;
    const res = await fetch(`${bridgeUrl}/v1/generate`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        prompt,
        provider: bridgeProvider,
        model: entry.model,
        sessionKey: options.sessionKey,
        conversationTitle: options.conversationTitle,
      }),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!res.ok) throw new Error(`${bridgeLabel} HTTP ${res.status}`);
    const data = (await res.json()) as { text?: string; durationMs?: number };
    return {
      text: data.text ?? "",
      providerLabel: entry.id,
      durationMs: data.durationMs ?? Date.now() - start,
    };
  }

  if (entry.id === "openai-compatible") {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("Thiếu OPENAI_API_KEY cho openai-compatible.");
    const provider = new OpenAiCompatibleChatProvider({
      baseUrl: baseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      apiKey,
      model: entry.model,
      timeoutMs: options.timeoutMs,
    });
    const out = await provider.generate(prompt);
    return { text: out.text, providerLabel: "openai-compatible", durationMs: out.durationMs };
  }

  if (entry.id === "claude-api") {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("Thiếu ANTHROPIC_API_KEY cho claude-api.");
    const provider = new ClaudeApiProvider({
      baseUrl: baseUrl || ANTHROPIC_API_BASE,
      apiKey,
      model: entry.model,
      timeoutMs: options.timeoutMs,
    });
    const out = await provider.generate(prompt);
    return { text: out.text, providerLabel: "claude-api", durationMs: out.durationMs };
  }

  // gemini-api or gemini-proxy
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error(`Thiếu GEMINI_API_KEY cho ${entry.id}.`);
  const root = modelApiRoot(entry.id === "gemini-api" ? GEMINI_API_BASE : baseUrl);
  if (!root) throw new Error(`URL không hợp lệ cho ${entry.id}.`);
  const endpoint = `${root}/models/${encodeURIComponent(entry.model)}:generateContent`;
  const payload = (await postConfiguredModel(
    endpoint,
    { "x-goog-api-key": apiKey, "content-type": "application/json" },
    { contents: [{ role: "user", parts: [{ text: prompt }] }] },
    AbortSignal.timeout(options.timeoutMs),
  )) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const text = (payload.candidates?.[0]?.content?.parts ?? [])
    .map((p) => (typeof p.text === "string" ? p.text : ""))
    .join("")
    .trim();
  return { text: text || "(Gemini API không trả về nội dung.)", providerLabel: entry.id, durationMs: Date.now() - start };
}

export async function dispatchViaStageRouter(
  prompt: string,
  options: {
    sessionKey?: string | undefined;
    conversationTitle?: string | undefined;
    tier?: "fast" | "balanced" | "reasoning" | undefined;
    timeoutMs: number;
    sandboxRoot?: string | undefined;
  },
): Promise<{ text: string; providerLabel: string; durationMs: number; stage: StageId; usedFallback: boolean } | null> {
  const cfg = loadStageRoutingConfig(options.sandboxRoot);
  if (!cfg.enabled) return null;

  const stage = resolveStageId(options);
  const route = cfg.stages[stage];
  const byId = new Map(cfg.providers.map((p) => [p.id, p]));

  const candidateIds: StageProviderId[] = [];
  if (route.primaryId) candidateIds.push(route.primaryId);
  if (route.fallbackId && route.fallbackId !== route.primaryId) {
    candidateIds.push(route.fallbackId);
  }

  let lastErr: unknown = null;
  for (let i = 0; i < candidateIds.length; i += 1) {
    const id = candidateIds[i]!;
    const entry = byId.get(id);
    if (!entry || !entry.enabled) continue;
    try {
      const out = await invokeStageProvider(entry, prompt, options);
      return { ...out, stage, usedFallback: i > 0 };
    } catch (err) {
      lastErr = err;
      console.warn(`[StageRouter] Stage=${stage} provider=${id} failed:`, err instanceof Error ? err.message : String(err));
    }
  }

  if (lastErr) {
    throw lastErr;
  }
  return null;
}
