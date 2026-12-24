import dns from "node:dns/promises";
import net from "node:net";
import { requestPinnedUrl } from "./pinned-http.js";

export interface SafeExternalFetchOptions {
  timeoutMs?: number | undefined;
  maxRedirects?: number | undefined;
  maxBytes?: number | undefined;
  headers?: Record<string, string> | undefined;
  lookupFn?: ((host: string) => Promise<Array<{ address: string }>>) | undefined;
}

export interface SafeExternalFetchResult {
  finalUrl: string;
  status: number;
  contentType: string;
  buffer: Buffer;
}

/** Preserve HTTP evidence without parsing localized error text in callers. */
export class SafeExternalHttpError extends Error {
  constructor(public readonly status: number, public readonly url: string) {
    super(`HTTP ${status} khi tải ${url}`);
    this.name = "SafeExternalHttpError";
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB

export function isPrivateOrReservedIp(ip: string): boolean {
  let cleaned = ip.trim().toLowerCase();
  if (net.isIPv6(cleaned)) {
    // WHATWG normalization covers expanded and hex-encoded mapped addresses too.
    cleaned = new URL(`http://[${cleaned}]/`).hostname.slice(1, -1);
    const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/.exec(cleaned);
    if (mapped) {
      const high = Number.parseInt(mapped[1]!, 16);
      const low = Number.parseInt(mapped[2]!, 16);
      return isPrivateOrReservedIp([high >>> 8, high & 255, low >>> 8, low & 255].join("."));
    }
  }

  // IPv4-mapped IPv6 (e.g., ::ffff:127.0.0.1 or ::ffff:192.168.1.1)
  if (cleaned.startsWith("::ffff:")) {
    const mappedV4 = cleaned.slice(7);
    if (net.isIPv4(mappedV4)) {
      return isPrivateOrReservedIp(mappedV4);
    }
  }

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts as [number, number, number, number];
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === "::" || cleaned === "::1") return true;
    if (cleaned.startsWith("fc") || cleaned.startsWith("fd")) return true; // fc00::/7 ULA
    if (/^fe[89ab]/i.test(cleaned)) return true; // fe80::/10 link-local
    if (cleaned.startsWith("ff")) return true; // multicast
    return false;
  }

  return true;
}

export async function assertSafePublicUrl(
  rawUrl: string,
  lookupFn: (host: string) => Promise<Array<{ address: string }>> = (host) =>
    dns.lookup(host, { all: true }),
): Promise<URL> {
  return (await resolveSafePublicUrl(rawUrl, lookupFn)).url;
}

export async function resolveSafePublicUrl(
  rawUrl: string,
  lookupFn: (host: string) => Promise<Array<{ address: string }>> = host => dns.lookup(host, { all: true }),
): Promise<{ url: URL; addresses: Array<{ address: string }> }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`URL không hợp lệ: "${rawUrl}"`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Chỉ cho phép giao thức http:// hoặc https:// (nhận được "${parsed.protocol}").`);
  }
  if (parsed.username || parsed.password) throw new Error("URL không được chứa thông tin đăng nhập.");

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error(`Từ chối truy cập địa chỉ nội bộ (SSRF protection): "${host}".`);
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error(`Từ chối truy cập IP nội bộ/loopback (SSRF protection): "${host}".`);
    }
    return { url: parsed, addresses: [{ address: host }] };
  }

  const records = await lookupFn(host);
  if (records.length === 0) {
    throw new Error(`Không phân giải được tên miền "${host}".`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Tên miền "${host}" trỏ tới IP nội bộ (${rec.address}) — đã chặn theo quy tắc SSRF.`);
    }
  }

  return { url: parsed, addresses: records.map(({ address }) => ({ address })) };
}

export async function withAbort<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([pending, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function readResponseBufferLimited(response: Response, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
  const contentLenHeader = response.headers.get("content-length");
  if (contentLenHeader) {
    const declared = Number(contentLenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`Kích thước dữ liệu tải về (${declared} bytes) vượt quá giới hạn ${maxBytes} bytes.`);
    }
  }

  if (!response.body) {
    return Buffer.alloc(0);
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await withAbort(reader.read(), signal);
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          throw new Error(`Dữ liệu tải về vượt quá giới hạn an toàn (${maxBytes} bytes).`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    }
  } catch (err) {
    await reader.cancel().catch(() => undefined);
    throw err;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
}

/**
 * Unified SSRF-safe external HTTP downloader (ADR-11.3):
 * - Validates DNS & public IP before every request AND every redirect hop;
 * - Enforces one deadline across DNS, redirects and body, plus a streaming byte cap.
 * - Pins each socket lookup to that hop's validated addresses while retaining TLS hostname checks.
 */
export async function safeExternalFetch(
  rawUrl: string,
  options?: SafeExternalFetchOptions,
): Promise<SafeExternalFetchResult> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRedirects = options?.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
  const lookupFn = options?.lookupFn;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647
      || !Number.isSafeInteger(maxRedirects) || maxRedirects < 0
      || !Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new Error("Giới hạn tải URL không hợp lệ.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Hết thời gian tải URL.", "TimeoutError")), timeoutMs);
  const signal = controller.signal;

  try {
    let resolved = await withAbort(resolveSafePublicUrl(rawUrl, lookupFn), signal);
    let currentUrl = resolved.url.toString();
    let headers: Record<string, string> = { "User-Agent": "Mozilla/5.0 (compatible; CucSucBot/2.0; +https://telegram.org)", ...options?.headers };

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      signal.throwIfAborted();
      const response = await withAbort(requestPinnedUrl(currentUrl, { addresses: resolved.addresses, headers, signal }), signal);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch(() => undefined);
        if (!location) {
          throw new Error(`HTTP ${response.status} chuyển hướng nhưng thiếu Location header.`);
        }
        if (hop === maxRedirects) break;
        const nextUrl = new URL(location, currentUrl).toString();
        const next = await withAbort(resolveSafePublicUrl(nextUrl, lookupFn), signal);
        if (next.url.origin !== resolved.url.origin) {
          headers = Object.fromEntries(Object.entries(headers).filter(([name]) =>
            !["authorization", "cookie", "proxy-authorization"].includes(name.toLowerCase())));
        }
        resolved = next;
        currentUrl = next.url.toString();
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new SafeExternalHttpError(response.status, currentUrl);
      }

      const buffer = await readResponseBufferLimited(response, maxBytes, signal);
      const contentType = response.headers.get("content-type") ?? "application/octet-stream";
      return {
        finalUrl: currentUrl,
        status: response.status,
        contentType,
        buffer,
      };
    }

    throw new Error(`Quá nhiều lần chuyển hướng (>${maxRedirects}) khi tải URL.`);
  } finally {
    clearTimeout(timer);
  }
}
