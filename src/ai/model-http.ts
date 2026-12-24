import dns from "node:dns/promises";
import { requestPinnedUrl } from "../security/pinned-http.js";
import { readResponseBufferLimited, resolveSafePublicUrl, withAbort } from "../security/safe-fetch.js";

export class ModelHttpError extends Error {
  constructor(public readonly status: number) { super(`Dịch vụ model trả về HTTP ${status}.`); }
}

export class ModelResponseError extends Error {
  constructor() { super("Model không trả về nội dung hợp lệ."); }
}

export const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";
const localHosts = new Set(["127.0.0.1", "[::1]", "localhost", "host.docker.internal"]);

/** The console accepts API roots, never credential-bearing URLs or complete action URLs. */
export function modelApiRoot(input: string): string | undefined {
  const value = input.trim();
  if (!/^https?:\/\//i.test(value) || /[?#@\\%\s]/.test(value) || /\/{1,2}\.{1,2}(?:\/|$)/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.username || url.password || (url.protocol !== "https:" && !localHosts.has(url.hostname))) return;
    const root = url.href.replace(/\/+$/, "");
    if (root.length > 512 || !/^\/[a-z\d_/.-]*$/i.test(url.pathname) ||
      /\/(?:chat\/completions|models|responses|generateContent)$/i.test(root)) return;
    return root;
  } catch { return; }
}

export type ModelPost = (url: string, headers: Record<string, string>, body: unknown, signal: AbortSignal) => Promise<unknown>;

async function readJson(response: Response, signal: AbortSignal, credential?: string) {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new ModelHttpError(response.status);
  }
  const data = await readResponseBufferLimited(response, 2 * 1024 * 1024, signal);
  // Never surface credentials echoed in a proxy response as a model ID or reply.
  try {
    const value = JSON.parse(data.toString("utf8")) as unknown;
    if (credential && credential.length >= 6 && JSON.stringify(value).includes(credential)) throw new ModelResponseError();
    return value;
  }
  catch { throw new ModelResponseError(); }
}

/** Preserve the startup transport for environment-configured APIs. */
export const postModelJson: ModelPost = async (url, headers, body, signal) => {
  const response = await fetch(url, {
    method: "POST", redirect: "error", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body), signal,
  });
  return readJson(response, signal);
};

/** Only the console's explicit local proxy choices may resolve to a private host. */
export async function requestConfiguredModel(url: string, headers: Record<string, string>, signal: AbortSignal, body?: unknown) {
  const target = new URL(url);
  const local = localHosts.has(target.hostname);
  if (!local && target.protocol !== "https:") throw new Error("Cần HTTPS.");
  const addresses = local
    ? target.hostname === "host.docker.internal"
      ? await withAbort(dns.lookup(target.hostname, { all: true }), signal)
      : [{ address: target.hostname === "[::1]" ? "::1" : "127.0.0.1" }]
    : (await withAbort(resolveSafePublicUrl(url), signal)).addresses;
  signal.throwIfAborted();
  const response = await requestPinnedUrl(url, {
    addresses, signal, headers: { ...headers, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { postJson: JSON.stringify(body) }),
  });
  return readJson(response, signal, headers["x-goog-api-key"] ?? headers.Authorization?.replace(/^Bearer /, ""));
}

export const postConfiguredModel: ModelPost = (url, headers, body, signal) =>
  requestConfiguredModel(url, headers, signal, body);

export function modelDeadline(timeoutMs: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
