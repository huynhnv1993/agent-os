import http from "node:http";
import https from "node:https";
import net from "node:net";
import { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/** Internal transport. Call only with validated addresses. Redirects are never followed here. */
export function requestPinnedUrl(url: string, options: {
  addresses: readonly { address: string }[];
  headers: Record<string, string>;
  signal: AbortSignal;
  postJson?: string;
}): Promise<Response> {
  const target = new URL(url);
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const addresses = options.addresses.map(({ address }) => ({ address, family: net.isIP(address) }));
  if (!addresses.length || addresses.some(entry => entry.family === 0)) return Promise.reject(new Error("Invalid pinned addresses"));
  const headers = Object.fromEntries(Object.entries(options.headers).filter(([name]) => !["host", "connection", "accept-encoding"].includes(name.toLowerCase())));
  headers["Accept-Encoding"] = "gzip, deflate, br";
  return new Promise<Response>((resolve, reject) => {
    const request = (target.protocol === "https:" ? https : http).request(target, {
      method: options.postJson === undefined ? "GET" : "POST", agent: false, headers, signal: options.signal,
      // Keep the URL hostname for Host and TLS verification; only socket DNS is pinned.
      lookup: (hostname, lookupOptions, callback) => {
        if (hostname !== host) { callback(new Error("Pinned hostname changed"), "", 4); return; }
        const family = lookupOptions.family;
        const eligible = family === 4 || family === 6 ? addresses.filter(entry => entry.family === family) : addresses;
        if (!eligible.length) { callback(new Error("No approved address for requested family"), "", 4); return; }
        if (lookupOptions.all) callback(null, eligible);
        else callback(null, eligible[0]!.address, eligible[0]!.family);
      },
    }, incoming => {
      try {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(incoming.headers)) {
          if (Array.isArray(value)) for (const item of value) responseHeaders.append(name, item);
          else if (value !== undefined) responseHeaders.set(name, value);
        }
        const status = incoming.statusCode ?? 502;
        if ([204, 205, 304].includes(status)) {
          incoming.destroy();
          resolve(new Response(null, { status, headers: responseHeaders }));
          return;
        }
        const encoding = responseHeaders.get("content-encoding")?.trim().toLowerCase();
        const decoder = encoding === "gzip" ? createGunzip() : encoding === "deflate" ? createInflate()
          : encoding === "br" ? createBrotliDecompress() : undefined;
        if (encoding && encoding !== "identity" && !decoder) throw new Error("Unsupported content encoding");
        let body: Readable = incoming;
        if (decoder) {
          incoming.on("error", error => decoder.destroy(error));
          decoder.on("close", () => incoming.destroy());
          incoming.pipe(decoder);
          body = decoder;
          // The streaming byte limit applies to decoded bytes, not compressed Content-Length.
          responseHeaders.delete("content-encoding");
          responseHeaders.delete("content-length");
        }
        resolve(new Response(Readable.toWeb(body) as ReadableStream<Uint8Array>, { status, headers: responseHeaders }));
      } catch (error) { incoming.destroy(); reject(error); }
    });
    request.on("error", reject);
    request.end(options.postJson);
  });
}
