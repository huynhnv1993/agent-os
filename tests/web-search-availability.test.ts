import { afterEach, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); vi.resetModules(); });
const resultHtml = '<a class="result__a" href="https://example.org/report">Report about captcha testing</a>';

it("returns structured blocked observations without appending repeated transport errors to the group reply", async () => {
  const fetcher = vi.fn(async () => new Response('<div class="anomaly-modal">verification</div>'));
  vi.stubGlobal("fetch", fetcher);
  const { handleIntelligenceAction } = await import("../src/telegram/actions/intelligence-actions.js");
  const state = { lines: [] as string[], observations: [] as any[], isAdmin: false };
  const deps = { audit: { log: vi.fn(async () => undefined) } } as any;
  const context = { chatId: -100, userId: 101, role: "member" } as any;
  await handleIntelligenceAction({ type: "web_search", query: "first" }, context, deps, state);
  await handleIntelligenceAction({ type: "web_search", query: "alternative" }, context, deps, state);
  expect(state.lines).toEqual([]);
  expect(state.observations.map(item => ({ tool: item.tool, status: item.status, code: JSON.parse(item.output).code })))
    .toEqual(Array.from({ length: 2 }, () => ({ tool: "web_search", status: "failed", code: "challenge" })));
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("serializes and reuses identical queries across concurrent calls without treating ordinary captcha text as a block", async () => {
  const fetcher = vi.fn(async () => new Response(resultHtml));
  vi.stubGlobal("fetch", fetcher);
  const { searchWeb } = await import("../src/tools/web-fetcher.js");
  const results = await Promise.all([searchWeb("fixture report", 1), searchWeb("fixture report", 6)]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(results).toEqual([[{ title: "Report about captcha testing", url: "https://example.org/report", snippet: "" }], [{ title: "Report about captcha testing", url: "https://example.org/report", snippet: "" }]]);
});

it("blocks queued alternative queries after a challenge and recovers after the cooldown without automatic retries", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('<div class="anomaly-modal">verification</div>')).mockResolvedValue(new Response(resultHtml));
  vi.stubGlobal("fetch", fetcher);
  const { searchWeb } = await import("../src/tools/web-fetcher.js");
  const outcomes = await Promise.allSettled([searchWeb("first"), searchWeb("different"), searchWeb("another")]);
  expect(outcomes.map(result => result.status === "rejected" ? result.reason.reason : "unexpected")).toEqual(["challenge", "challenge", "challenge"]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(60_001);
  expect(await searchWeb("different")).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each(["120", new Date(Date.now() + 120_000).toUTCString()])("honors Retry-After for HTTP 429: %s", async retryAfter => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("limited", { status: 429, headers: { "Retry-After": retryAfter } })));
  const { searchWeb } = await import("../src/tools/web-fetcher.js");
  await expect(searchWeb("fixture")).rejects.toMatchObject({ reason: "rate_limit" });
  await vi.advanceTimersByTimeAsync(60_001);
  await expect(searchWeb("changed fixture")).rejects.toMatchObject({ reason: "rate_limit" });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("serves fresh cached evidence during a provider block and expires it afterwards", async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockResolvedValueOnce(new Response(resultHtml)).mockImplementation(async () => new Response('<form id="challenge-form"></form>'));
  vi.stubGlobal("fetch", fetcher);
  const { searchWeb } = await import("../src/tools/web-fetcher.js");
  const first = await searchWeb("known");
  first[0]!.title = "caller mutation";
  await expect(searchWeb("new")).rejects.toMatchObject({ reason: "challenge" });
  expect((await searchWeb("known"))[0]?.title).toBe("Report about captcha testing");
  expect(fetcher).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60_001);
  await expect(searchWeb("known")).rejects.toMatchObject({ reason: "challenge" });
  expect(fetcher).toHaveBeenCalledTimes(3);
});
