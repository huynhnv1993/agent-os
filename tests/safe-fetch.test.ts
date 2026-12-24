import * as pinnedHttp from "../src/security/pinned-http.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assertSafePublicUrl, isPrivateOrReservedIp, safeExternalFetch } from "../src/security/safe-fetch.js";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const lookupFn = async () => [{ address: "93.184.216.34" }];
function responseWithBody(status = 200, headers: Record<string, string> = {}) {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new TextEncoder().encode("fixture")); }, cancel,
  });
  return { response: new Response(stream, { status, headers }), cancel };
}

describe("Bounded external fetch", () => {
  it("normalizes IPv6 forms consistently while keeping public addresses usable", async () => {
    for (const value of ["::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:c0a8:101"]) {
      expect(isPrivateOrReservedIp(value)).toBe(true);
    }
    for (const value of ["8.8.8.8", "::ffff:808:808", "2001:4860:4860::8888"]) {
      expect(isPrivateOrReservedIp(value)).toBe(false);
    }
    const unusedLookup = vi.fn(lookupFn);
    await expect(assertSafePublicUrl("http://[::1]/", unusedLookup)).rejects.toThrow(/SSRF/);
    expect((await assertSafePublicUrl("https://[2001:4860:4860::8888]/", unusedLookup)).hostname).toBe("[2001:4860:4860::8888]");
    expect(unusedLookup).not.toHaveBeenCalled();
  });

  it("downloads a bounded public response and retains HTTP metadata", async () => {
    vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(vi.fn(async () => new Response("fixture", { headers: { "content-type": "text/plain" } })));
    expect(await safeExternalFetch("https://source.test/report", { lookupFn, maxBytes: 7 })).toEqual({
      finalUrl: "https://source.test/report", status: 200, contentType: "text/plain", buffer: Buffer.from("fixture"),
    });
  });

  it.each(["redirect", "missing-location", "redirect-limit", "http-error", "declared-limit"])("cancels response bodies on %s", async scenario => {
    const fixture = responseWithBody(
      scenario.includes("redirect") || scenario === "missing-location" ? 302 : scenario === "http-error" ? 404 : 200,
      scenario === "missing-location" ? {} : scenario.includes("redirect") ? { location: "/next" } : scenario === "declared-limit" ? { "content-length": "100" } : {},
    );
    const fetcher = vi.fn().mockResolvedValueOnce(fixture.response).mockResolvedValue(new Response("ok"));
    vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
    const request = safeExternalFetch("https://source.test/report", { lookupFn, maxBytes: 10, maxRedirects: scenario === "redirect-limit" ? 0 : 1 });
    if (scenario === "redirect") {
      expect(await request).toMatchObject({ finalUrl: "https://source.test/next", buffer: Buffer.from("ok") });
    } else {
      await expect(request).rejects.toThrow();
    }
    expect(fixture.cancel).toHaveBeenCalledTimes(1);
  });

  it("cancels a stream once its observed bytes exceed the cap", async () => {
    const fixture = responseWithBody();
    vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(vi.fn(async () => fixture.response));
    await expect(safeExternalFetch("https://source.test/report", { lookupFn, maxBytes: 3 })).rejects.toThrow(/giới hạn/);
    expect(fixture.cancel).toHaveBeenCalledTimes(1);
    expect(fixture.response.body?.locked).toBe(false);
  });

  it("uses one deadline for redirects and the final body", async () => {
    vi.useFakeTimers();
    const redirect = responseWithBody(302, { location: "/next" });
    const body = responseWithBody();
    const signals: AbortSignal[] = [];
    vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(vi.fn(async (_url: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      if (signals.length === 1) {
        await new Promise(resolve => setTimeout(resolve, 60));
        return redirect.response;
      }
      return body.response;
    }));
    const failure = expect(safeExternalFetch("https://source.test/report", { lookupFn, timeoutMs: 100 })).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(100);
    await failure;
    expect(signals).toHaveLength(2);
    expect(signals[0]).toBe(signals[1]);
    expect(redirect.cancel).toHaveBeenCalledOnce();
    expect(body.cancel).toHaveBeenCalledOnce();
  });

  it("bounds a stalled DNS lookup without starting HTTP", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn();
    vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
    const failure = expect(safeExternalFetch("https://source.test/report", {
      lookupFn: () => new Promise(() => {}), timeoutMs: 100,
    })).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(100);
    await failure;
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("revalidates every redirect destination and closes the preceding response", async () => {
    const fixture = responseWithBody(302, { location: "https://internal.test/report" });
    const fetcher = vi.fn(async () => fixture.response);
    vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
    await expect(safeExternalFetch("https://source.test/report", {
      lookupFn: async host => [{ address: host === "source.test" ? "93.184.216.34" : "127.0.0.1" }],
    })).rejects.toThrow(/SSRF/);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fixture.cancel).toHaveBeenCalledOnce();
  });

  it.each([{ timeoutMs: 0 }, { maxBytes: -1 }, { maxRedirects: -1 }, { maxBytes: NaN }])("rejects invalid resource limits %j", async limits => {
    const fetcher = vi.fn();
    vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
    await expect(safeExternalFetch("https://source.test/report", { lookupFn, ...limits })).rejects.toThrow(/không hợp lệ/);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
