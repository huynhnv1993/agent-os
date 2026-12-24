import http from "node:http";
import https from "node:https";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { gzipSync, brotliCompressSync, deflateSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { safeExternalFetch } from "../src/security/safe-fetch.js";
import { requestPinnedUrl } from "../src/security/pinned-http.js";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const publicAddress = "93.184.216.34";
const lookupFn = vi.fn(async () => [{ address: publicAddress }]);

function transport(responses: Array<{ status?: number; headers?: Record<string, string>; body?: Buffer; stall?: boolean }> = [{}]) {
  const calls: Array<{ url: URL; options: http.RequestOptions; incoming: PassThrough }> = [];
  const implementation = (url: URL, options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    const fixture = responses[Math.min(calls.length, responses.length - 1)]!;
    const incoming = Object.assign(new PassThrough(), { statusCode: fixture.status ?? 200, headers: fixture.headers ?? {} });
    calls.push({ url, options, incoming });
    const request = new EventEmitter() as EventEmitter & { end: () => void };
    request.end = () => {
      const abort = () => { incoming.destroy(options.signal?.reason); request.emit("error", options.signal?.reason); };
      options.signal?.addEventListener("abort", abort, { once: true });
      incoming.once("close", () => options.signal?.removeEventListener("abort", abort));
      queueMicrotask(() => {
        callback(incoming as unknown as http.IncomingMessage);
        if (!fixture.stall) incoming.end(fixture.body ?? Buffer.from("fixture"));
      });
    };
    return request;
  };
  vi.spyOn(http, "request").mockImplementation(implementation as never);
  vi.spyOn(https, "request").mockImplementation(implementation as never);
  return calls;
}

function socketLookup(call: { url: URL; options: http.RequestOptions }, options: { all?: boolean; family?: number } = {}) {
  return new Promise<unknown>((resolve, reject) => (call.options.lookup as Function)(call.url.hostname.replace(/^\[|\]$/g, ""), options,
    (error: Error | null, address: unknown, family: number) => error ? reject(error) : resolve(options.all ? address : { address, family })));
}

describe("Pinned transport through the full downloader", () => {
  it("uses the approved DNS snapshot for connection lookup and retains TLS hostname", async () => {
    const calls = transport();
    const lookup = vi.fn().mockResolvedValueOnce([{ address: publicAddress }]).mockResolvedValue([{ address: "127.0.0.1" }]);
    const result = await safeExternalFetch("https://source.test/report", { lookupFn: lookup });
    expect(result.buffer.toString()).toBe("fixture");
    expect(lookup).toHaveBeenCalledExactlyOnceWith("source.test");
    expect(await socketLookup(calls[0]!)).toEqual({ address: publicAddress, family: 4 });
    expect(await socketLookup(calls[0]!, { all: true })).toEqual([{ address: publicAddress, family: 4 }]);
    expect(calls[0]!.url.hostname).toBe("source.test");
    expect(calls[0]!.options).toMatchObject({ method: "GET", agent: false });
    expect(calls[0]!.options).not.toHaveProperty("rejectUnauthorized", false);
    expect(calls[0]!.options).not.toHaveProperty("servername", publicAddress);
    await expect(socketLookup(calls[0]!, { family: 6 })).rejects.toThrow("No approved address");
  });

  it("pins each redirect independently and strips credentials across origins", async () => {
    const calls = transport([{ status: 302, headers: { location: "https://second.test/page" } }, {}]);
    const lookup = vi.fn(async (host: string) => [{ address: host === "source.test" ? publicAddress : "8.8.8.8" }]);
    const result = await safeExternalFetch("https://source.test/report", { lookupFn: lookup,
      headers: { Authorization: "fixture-only", Cookie: "fixture-only", Host: "incorrect.test", "X-Fixture": "retained" } });
    expect(result.finalUrl).toBe("https://second.test/page");
    expect(await socketLookup(calls[0]!)).toEqual({ address: publicAddress, family: 4 });
    expect(await socketLookup(calls[1]!)).toEqual({ address: "8.8.8.8", family: 4 });
    expect(calls[0]!.options.headers).toMatchObject({ Authorization: "fixture-only" });
    expect(calls[1]!.options.headers).toEqual({ "User-Agent": expect.any(String), "X-Fixture": "retained", "Accept-Encoding": "gzip, deflate, br" });
    expect(calls[0]!.incoming.destroyed).toBe(true);
  });

  it("retains same-origin authorization but never accepts an overriding Host header", async () => {
    const calls = transport([{ status: 302, headers: { location: "/new" } }, {}]);
    await safeExternalFetch("https://source.test/old", { lookupFn, headers: { authorization: "fixture-only", host: "incorrect.test" } });
    expect(calls[1]!.options.headers).toMatchObject({ authorization: "fixture-only" });
    expect(calls[1]!.options.headers).not.toHaveProperty("host");
  });

  it.each(["http://8.8.8.8/", "https://[2001:4860:4860::8888]/"])("keeps validated IP literals usable: %s", async url => {
    const calls = transport(); const lookup = vi.fn();
    expect((await safeExternalFetch(url, { lookupFn: lookup })).status).toBe(200);
    expect(lookup).not.toHaveBeenCalled();
    expect(calls[0]!.url.toString()).toBe(url);
  });

  it("rejects mixed private/public resolution before opening a connection", async () => {
    const calls = transport();
    await expect(safeExternalFetch("https://source.test/", { lookupFn: async () => [{ address: publicAddress }, { address: "::ffff:7f00:1" }] })).rejects.toThrow(/SSRF/);
    expect(calls).toEqual([]);
  });

  it("rejects credential-bearing URLs before DNS or transport", async () => {
    const calls = transport(); const lookup = vi.fn();
    await expect(safeExternalFetch("https://fixture:fixture@source.test/", { lookupFn: lookup })).rejects.toThrow(/đăng nhập/);
    expect(calls).toEqual([]); expect(lookup).not.toHaveBeenCalled();
  });

  it.each(["gzip", "br", "deflate"] as const)("decodes %s and applies the byte cap after decompression", async encoding => {
    const encode = { gzip: gzipSync, br: brotliCompressSync, deflate: deflateSync }[encoding];
    const body = encode(Buffer.from("sample ".repeat(10)));
    const calls = transport([{ headers: { "content-encoding": encoding, "content-length": String(body.length) }, body }]);
    expect((await safeExternalFetch("https://source.test/", { lookupFn, maxBytes: 70 })).buffer.toString()).toBe("sample ".repeat(10));
    await expect(safeExternalFetch("https://source.test/", { lookupFn, maxBytes: 8 })).rejects.toThrow(/giới hạn/);
    expect(calls[1]!.incoming.destroyed).toBe(true);
  });

  it("propagates malformed compressed data and closes its response", async () => {
    const calls = transport([{ headers: { "content-encoding": "gzip" }, body: Buffer.from("invalid gzip") }]);
    await expect(safeExternalFetch("https://source.test/", { lookupFn })).rejects.toThrow();
    expect(calls[0]!.incoming.destroyed).toBe(true);
  });

  it("cancels a stalled body at the shared deadline", async () => {
    vi.useFakeTimers();
    const calls = transport([{ stall: true }]);
    const failure = expect(safeExternalFetch("https://source.test/", { lookupFn, timeoutMs: 100 })).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(100); await failure;
    expect(calls[0]!.incoming.destroyed).toBe(true);
    expect(calls[0]!.options.signal?.aborted).toBe(true);
  });

  it("returns an empty body for 204 and releases the stream", async () => {
    const calls = transport([{ status: 204 }]);
    expect(await safeExternalFetch("https://source.test/", { lookupFn })).toMatchObject({ status: 204, buffer: Buffer.alloc(0) });
    expect(calls[0]!.incoming.destroyed).toBe(true);
  });

  it("passes connection failures to the caller", async () => {
    vi.spyOn(https, "request").mockImplementation((() => {
      const request = new EventEmitter() as EventEmitter & { end: () => void };
      request.end = () => request.emit("error", new Error("fixture connection failure"));
      return request;
    }) as never);
    await expect(requestPinnedUrl("https://source.test/", { addresses: [{ address: publicAddress }], headers: {}, signal: new AbortController().signal })).rejects.toThrow("fixture connection failure");
  });
});
