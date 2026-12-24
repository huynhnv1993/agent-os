import * as pinnedHttp from "../src/security/pinned-http.js";
import { afterEach, expect, it, vi } from "vitest";
import { SafeExternalHttpError, safeExternalFetch } from "../src/security/safe-fetch.js";
import { extractSameOriginLinks, fetchSafeWebPage, selectWebExcerpt } from "../src/tools/web-fetcher.js";
import { recoverMissingWebPage } from "../src/tools/web-source-recovery.js";
import { handleIntelligenceAction } from "../src/telegram/actions/intelligence-actions.js";

vi.mock("node:dns/promises", () => ({ default: { lookup: vi.fn(async () => [{ address: "93.184.216.34" }]) } }));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); vi.useRealTimers(); });
const html = (text: string) => new Response(text, { headers: { "content-type": "text/html" } });
const ctx = { chatId: -100, userId: 101, role: "member", displayName: "Fixture" } as any;

it("uses the remaining turn budget for the initial page fetch", async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(async (_url, options) => {
    signal = options.signal;
    return new Promise(() => {});
  });
  const state = { lines: [] as string[], observations: [] as any[], isAdmin: false };
  const task = handleIntelligenceAction({ type: "fetch_url", url: "https://example.test/report" }, { ...ctx, deadlineMs: Date.now() + 50 },
    { audit: { log: vi.fn() } } as any, state);
  await vi.advanceTimersByTimeAsync(50); await task;
  expect(signal?.aborted).toBe(true);
  expect(state.observations).toEqual([expect.objectContaining({ status: "failed" })]);
});

it("does not fetch after the turn deadline or ingest unavailable evidence", async () => {
  const fetcher = vi.spyOn(pinnedHttp, "requestPinnedUrl").mockRejectedValue(new Error("Must not start"));
  const ingest = vi.fn();
  const state = { lines: [] as string[], observations: [] as any[], isAdmin: false };
  await handleIntelligenceAction({ type: "fetch_url", url: "https://example.test/report" }, { ...ctx, deadlineMs: Date.now() - 1 },
    { audit: { log: vi.fn() }, memoryDb: { ingestDocumentChunks: ingest } } as any, state);
  expect(fetcher).not.toHaveBeenCalled(); expect(ingest).not.toHaveBeenCalled();
  expect(state.observations).toEqual([expect.objectContaining({ status: "failed" })]);
});

it("extracts actual same-origin links, resolves relative paths, deduplicates and ranks by requested topic", () => {
  expect(extractSameOriginLinks(`
    <a href="https://other.test/page">External</a><a href="javascript:bad()">Script</a>
    <a href="/docs/login">Login</a><a href='shapes'>Polygon &amp; line</a>
    <a href="/docs/shapes">Duplicate</a><a href="#local">Anchor</a>
    <a href="https://name:secret@example.test/private">Credential URL</a>
    <a data-href="/guessed">Inactive attribute</a><!-- <a href="/comment">Hidden</a> -->
    <script><a href="/injected">Script anchor</a></script>`, "https://example.test/docs/", "polygon", 2))
    .toEqual([{ title: "Polygon & line", url: "https://example.test/docs/shapes" }, { title: "Login", url: "https://example.test/docs/login" }]);
});

it("preserves the failed HTTP status and URL", async () => {
  vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(vi.fn(async () => new Response("missing", { status: 404 })));
  await expect(safeExternalFetch("https://example.test/docs/old")).rejects.toMatchObject({ name: "SafeExternalHttpError", status: 404, url: "https://example.test/docs/old" });
});

it("finds relevant source text beyond the initial excerpt and keeps within the output budget", () => {
  const text = "Unrelated introduction\n".repeat(500) + "Section: surfaces\n[Polygon guide](https://example.test/shapes)\nUse polygon overlays.\n";
  expect(selectWebExcerpt(text, "polygon")).toContain("https://example.test/shapes");
  expect(selectWebExcerpt(text, "polygon").length).toBeLessThanOrEqual(7000);
  expect(selectWebExcerpt(text, "absent")).toBe(text.slice(0, 7000));
});

it("discovers a replacement on a reachable ancestor without treating it as verified content", async () => {
  const fetcher = vi.fn(async () => html('<title>Docs</title><a href="new-polygons">Polygon guide</a>'));
  vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
  expect(await recoverMissingWebPage(new SafeExternalHttpError(404, "https://example.test/docs/old-polygon")))
    .toEqual({ inspectedIndexes: ["https://example.test/docs/"], discoveredFrom: "https://example.test/docs/", links: [{ title: "Polygon guide", url: "https://example.test/docs/new-polygons" }] });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("bounds index traversal to two ancestors and strips failed-page query parameters", async () => {
  const fetcher = vi.fn(async () => new Response("missing", { status: 404 }));
  vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
  expect(await recoverMissingWebPage(new SafeExternalHttpError(410, "https://example.test/docs/sdk/old/?token=fixture")))
    .toEqual({ inspectedIndexes: ["https://example.test/docs/sdk/", "https://example.test/docs/"], links: [] });
  expect(fetcher.mock.calls.map(call => call[0])).toEqual(["https://example.test/docs/sdk/", "https://example.test/docs/"]);
});

it.each([403, 429, 500])("does not navigate ancestors after HTTP %s", async status => {
  const fetcher = vi.fn(); vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
  expect(await recoverMissingWebPage(new SafeExternalHttpError(status, "https://example.test/docs/old"))).toEqual({ inspectedIndexes: [], links: [] });
  expect(fetcher).not.toHaveBeenCalled();
});

it("stops on blocked ancestor or exhausted turn deadline", async () => {
  const fetcher = vi.fn(async () => new Response("blocked", { status: 429 })); vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
  const error = new SafeExternalHttpError(404, "https://example.test/docs/sdk/old");
  expect(await recoverMissingWebPage(error)).toEqual({ inspectedIndexes: ["https://example.test/docs/sdk/"], links: [] });
  expect(await recoverMissingWebPage(error, Date.now() - 1)).toEqual({ inspectedIndexes: [], links: [] });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("keeps SSRF validation on recovery and rejects private redirect destinations", async () => {
  const fetcher = vi.fn(async () => new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } }));
  vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
  expect((await recoverMissingWebPage(new SafeExternalHttpError(404, "https://example.test/docs/old"))).links).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("returns failure observations without raw group error lines or ingesting a missing page", async () => {
  vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(vi.fn().mockResolvedValueOnce(new Response("missing", { status: 404 }))
    .mockImplementation(async () => html('<a href="current">Current documentation</a>')));
  const state = { lines: [] as string[], observations: [] as any[], isAdmin: false };
  const deps = { audit: { log: vi.fn() }, memoryDb: { ingestDocumentChunks: vi.fn() } } as any;
  await handleIntelligenceAction({ type: "fetch_url", url: "https://example.test/docs/old" }, ctx, deps, state);
  expect(state.lines).toEqual([]);
  expect(state.observations).toHaveLength(1);
  expect(state.observations[0]).toMatchObject({ tool: "fetch_url", status: "failed" });
  expect(state.observations[0].learningSources).toBeUndefined();
  expect(JSON.parse(state.observations[0].output)).toMatchObject({ code: "http_404", recovery: { discoveredFrom: "https://example.test/docs/", links: [{ title: "Current documentation", url: "https://example.test/docs/current" }] } });
  expect(deps.memoryDb.ingestDocumentChunks).not.toHaveBeenCalled();
});

it("labels successful fetches and exposes navigation links", async () => {
  vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(vi.fn(async () => html('<title>Docs</title><p>A short guide.</p><a href="shapes">Shapes</a>')));
  const page = await fetchSafeWebPage("https://example.test/docs/");
  expect(page).toMatchObject({ title: "Docs", links: [{ title: "Shapes", url: "https://example.test/docs/shapes" }] });
  const state = { lines: [] as string[], observations: [] as any[], isAdmin: false };
  await handleIntelligenceAction({ type: "fetch_url", url: page.url }, ctx, { audit: { log: vi.fn() } } as any, state);
  expect(state.observations[0]).toMatchObject({ tool: "fetch_url", status: "success" });
  expect(state.observations[0].learningSources).toEqual([{ chatId: ctx.chatId, kind: "document", sourceRef: page.url, content: page.excerpt }]);
});

it("does not mistake a 200 verification page for research content or follow its links", async () => {
  const fetcher = vi.fn(async () => html('<form id="challenge-form"><a href="verify">Verify access</a></form>'));
  vi.spyOn(pinnedHttp, "requestPinnedUrl").mockImplementation(fetcher);
  const state = { lines: [] as string[], observations: [] as any[], isAdmin: false };
  const ingestDocumentChunks = vi.fn();
  await handleIntelligenceAction({ type: "fetch_url", url: "https://example.test/docs/" }, ctx,
    { audit: { log: vi.fn() }, memoryDb: { ingestDocumentChunks } } as any, state);
  expect(JSON.parse(state.observations[0].output)).toMatchObject({ code: "challenge" });
  expect(state.observations[0].status).toBe("failed");
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(ingestDocumentChunks).not.toHaveBeenCalled();
});
