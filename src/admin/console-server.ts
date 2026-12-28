import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { ConsoleData, ConsoleError } from "./console-data.js";
import { TASK_PHASES } from "./task-monitor.js";
import { WorkflowConsole } from "./workflows.js";
import { WorkflowError } from "../workflows/definition.js";
import type { MemberAvatarReader } from "./member-avatar.js";
import type { MemberIdentityReader } from "./member-identity.js";
import { AdminChat } from "./chat.js";
import { ChatEvidence } from "./chat-evidence.js";
import type { WorkflowModel } from "../workflows/model.js";
import { EgressSanitizer } from "../security/egress-sanitizer.js";
import { ForgeToolStore } from "../forge/forge-store.js";
import { runInSandbox } from "../forge/sandbox-runner.js";
import { buildAgentRequest } from "../ai/prompt-builder.js";
import {
  analyzeNumberPoolSeries,
  analyzeNumericSeries,
  buildNumberPoolNeighborGaps,
} from "../ai/strategy-compute.js";
import { DatabaseSync } from "node:sqlite";
import { evaluateMentionHistory } from "../telegram/reply-guard.js";
import type { ModelSettings } from "./model-settings.js";
import { buildStageRoutingView, invokeStageProvider, saveStageRoutingConfig, stageRoutingConfigSchema } from "../ai/stage-router.js";
import { buildTelegramSettingsView, resetTelegramSettingsFile, saveTelegramSettingsUpdate, testTelegramBotToken } from "./telegram-settings.js";
import { discoverChannels, getSharedPaths, type ChannelPlatform } from "../core/tenant-paths.js";
import {
  deleteChannelAccount,
  listChannelAccounts,
  testChannelAccount,
  toggleChannelAccount,
  upsertChannelAccount,
} from "./channel-accounts.js";

export function createConsoleServer(data: ConsoleData, webRoot: string, chatModel?: WorkflowModel,
  sanitizer = new EgressSanitizer(), modelSettings?: ModelSettings) {
  const workflows = new WorkflowConsole(data, chatModel, sanitizer);
  const chat = new AdminChat(new ChatEvidence(data), chatModel, sanitizer);
  const bootstrap = randomBytes(32).toString("hex");
  const session = randomBytes(32).toString("hex");
  const expires = Date.now() + 8 * 3600000;
  let sessionExpires = expires;
  let consumed = false;
  const equal = (a: string, b: string) => {
    const left = Buffer.from(a); const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
  };
  const server = http.createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const json = (status: number, value: unknown) => { response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }); response.end(JSON.stringify(value)); };
    void (async () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new ConsoleError(503, "Dịch vụ chưa sẵn sàng.");
      const host = `127.0.0.1:${address.port}`;
      if (request.headers.host !== host) throw new ConsoleError(421, "Host không được phép.");
      if (request.headers.origin && request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không được phép.");
      if (request.method !== "GET" && request.method !== "POST") throw new ConsoleError(405, "Phương thức không được hỗ trợ.");
      if ((request.url?.length ?? 0) > 8192) throw new ConsoleError(414, "Yêu cầu quá dài.");
      const url = new URL(request.url ?? "/", `http://${host}`);
      if (request.method !== "GET" && !["/api/action", "/api/workflows", "/api/chat", "/api/config/model", "/api/config/routing", "/api/config/channels", "/api/config/telegram", "/api/group-config", "/api/member-rules", "/api/member-mentions", "/api/simulate-turn", "/api/forge/save", "/api/forge/test", "/api/forge/toggle", "/api/forge/rollback", "/api/forge/try", "/api/forge/security-check", "/api/forge/domain/save"].includes(url.pathname)) throw new ConsoleError(405, "Endpoint không hỗ trợ POST.");
      if (url.pathname.startsWith("/bootstrap/")) {
        if (consumed || Date.now() > expires || !equal(url.pathname.slice(11), bootstrap)) throw new ConsoleError(401, "Liên kết mở trang đã hết hiệu lực.");
        consumed = true;
        response.writeHead(303, { Location: "/", "Set-Cookie": `admin_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800` });
        response.end(); return;
      }
      const staticFiles: Record<string, { name: string; type: string }> = {
        "/": { name: "index.html", type: "text/html" }, "/app.js": { name: "app.js", type: "text/javascript" },
        "/style.css": { name: "style.css", type: "text/css" },
        "/inspectors.js": { name: "inspectors.js", type: "text/javascript" },
        "/knowledge-network.js": { name: "knowledge-network.js", type: "text/javascript" },
        "/knowledge-network-view.js": { name: "knowledge-network-view.js", type: "text/javascript" },
        "/knowledge-space.js": { name: "knowledge-space.js", type: "text/javascript" },
        "/knowledge-space-state.js": { name: "knowledge-space-state.js", type: "text/javascript" },
        "/knowledge-overview.js": { name: "knowledge-overview.js", type: "text/javascript" },
        "/rag-lab.js": { name: "rag-lab.js", type: "text/javascript" },
        "/diagnostics.js": { name: "diagnostics.js", type: "text/javascript" },
        "/workflows.js": { name: "workflows.js", type: "text/javascript" },
        "/workflow-guide.js": { name: "workflow-guide.js", type: "text/javascript" },
        "/workflow-evidence.js": { name: "workflow-evidence.js", type: "text/javascript" },
        "/workflows.css": { name: "workflows.css", type: "text/css" },
        "/model-settings.js": { name: "model-settings.js", type: "text/javascript" },
        "/channels-ui.js": { name: "channels-ui.js", type: "text/javascript" },
        "/forge-ui.js": { name: "forge-ui.js", type: "text/javascript" },
        "/model-settings.css": { name: "model-settings.css", type: "text/css" },
        "/task-center.js": { name: "task-center.js", type: "text/javascript" },
        "/member-analysis.js": { name: "member-analysis.js", type: "text/javascript" },
        "/chat.js": { name: "chat.js", type: "text/javascript" },
        "/chat.css": { name: "chat.css", type: "text/css" },
      };
      if (url.pathname === "/favicon.ico") {
        response.writeHead(200, { "Content-Type": "image/svg+xml" });
        response.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#121816"/><path fill="none" stroke="#34d399" stroke-width="1.5" d="M12 3 4 7v10l8 4 8-4V7L12 3Zm0 18v-9m-8-5 8 5 8-5"/></svg>');
        return;
      }
      const asset = staticFiles[url.pathname];
      if (asset) {
        const body = await fs.readFile(path.join(webRoot, asset.name));
        const headers: Record<string, string> = { "Content-Type": `${asset.type}; charset=utf-8` };
        // The owner explicitly requested direct access from any local browser.
        // Only a top-level direct/same-origin navigation can establish a session.
        if (url.pathname === "/" && request.headers["sec-fetch-mode"] === "navigate"
          && request.headers["sec-fetch-dest"] === "document"
          && ["none", "same-origin"].includes(String(request.headers["sec-fetch-site"]))) {
          sessionExpires = Date.now() + 8 * 3600000;
          headers["Set-Cookie"] = `admin_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`;
        }
        response.writeHead(200, headers); response.end(body); return;
      }
      const cookie = /(?:^|;\s*)admin_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie ?? "")?.[1] ?? "";
      if (Date.now() > sessionExpires || !equal(cookie, session)) throw new ConsoleError(401, "Mở trực tiếp địa chỉ admin trên máy này hoặc tải lại trang để tạo phiên.");
      const key = url.searchParams.get("group") ?? "";
      const query = (url.searchParams.get("q") ?? "").slice(0, 500);
      const modelReady = Boolean(chatModel) && (modelSettings?.chatReady ?? true);
      if (url.pathname === "/api/chat/groups") { json(200, { ...await data.chatGroups(), modelReady }); return; }
      if (url.pathname === "/api/config/model") {
        if (request.method !== "POST") throw new ConsoleError(405, "Chỉ hỗ trợ POST.");
        if (!modelSettings) throw new ConsoleError(503, "Cần mở trang quản trị chạy cùng bot để đổi model.");
        if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho cấu hình.");
        if (url.search || request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
          throw new ConsoleError(400, "Cần gửi cấu hình dưới dạng JSON trong thân yêu cầu.");
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
          size += (chunk as Buffer).length;
          if (size > 8192) throw new ConsoleError(413, "Cấu hình quá lớn.");
          chunks.push(chunk as Buffer);
        }
        let input: unknown;
        try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
        catch { throw new ConsoleError(400, "JSON không hợp lệ."); }
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        const result = await modelSettings.mutate(input, controller.signal);
        if (!response.destroyed) json(200, result);
        return;
      }
      if (url.pathname === "/api/chat") {
        if (request.method === "GET") { json(200, await chat.read(url.searchParams.get("id") ?? "", { preview: url.searchParams.get("preview") === "1" })); return; }
        if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho chat.");
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of request) { size += (chunk as Buffer).length; if (size > 16384) throw new ConsoleError(413, "Payload quá lớn."); chunks.push(chunk as Buffer); }
        let body: unknown;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new ConsoleError(400, "JSON không hợp lệ."); }
        if (body && typeof body === "object" && "cancel" in body && Object.keys(body).length === 1 && typeof body.cancel === "string") {
          json(200, chat.cancel(body.cancel)); return;
        }
        const start = () => chat.start(body, Boolean(chatModel) && (modelSettings?.chatReady ?? true));
        json(202, modelSettings ? modelSettings.runChat(start) : start()); return;
      }
      if (url.pathname === "/api/workflows") {
        if (request.method === "GET") { json(200, await workflows.read(key, url.searchParams.get("kind") ?? "data")); return; }
        if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho thao tác ghi.");
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of request) { size += (chunk as Buffer).length; if (size > 65536) throw new ConsoleError(413, "Payload quá lớn."); chunks.push(chunk as Buffer); }
        let body: unknown;
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new ConsoleError(400, "JSON không hợp lệ."); }
        if (body && typeof body === "object" && "op" in body && body.op === "inspect") {
          const controller = new AbortController();
          response.once("close", () => controller.abort());
          const result = await workflows.inspect(body, controller.signal);
          if (!response.destroyed) json(200, result);
          return;
        }
        if (body && typeof body === "object" && "op" in body && body.op === "route") {
          if (!modelReady) throw new WorkflowError(503, "Cần cấu hình AI cho trang quản trị để kiểm tra cách chọn quy trình.");
          const controller = new AbortController();
          response.once("close", () => controller.abort());
          const check = () => workflows.route(body, controller.signal);
          const result = await (modelSettings ? modelSettings.runChat(check) : check());
          if (!response.destroyed) json(200, result);
          return;
        }
        json(200, await workflows.mutate(body)); return;
      }
      if (url.pathname === "/api/groups") { json(200, await data.groupDirectory()); return; }
      if (url.pathname === "/api/overview") { json(200, await data.overview()); return; }
      if (url.pathname === "/api/task-monitor" && request.method === "GET") {
        const offset = Number(url.searchParams.get("offset") ?? 0), phase = url.searchParams.get("phase") ?? "";
        const action = url.searchParams.get("action") ?? "";
        if (!Number.isSafeInteger(offset) || offset < 0 || (phase && ![...TASK_PHASES, "open", "pending", "attention"].includes(phase as never))) {
          throw new ConsoleError(400, "Bộ lọc tác vụ không hợp lệ.");
        }
        if (action && !["pull_all", "index_rag", "analyze_members", "extract_domains", "analyze_archive_member"].includes(action)) {
          throw new ConsoleError(400, "Loại tác vụ không hợp lệ.");
        }
        json(200, await data.taskMonitor({ group: key, action, phase, q: query, offset })); return;
      }
      if (url.pathname === "/api/actions" && request.method === "GET") { json(200, await data.actionStatus(key)); return; }
      if (url.pathname === "/api/bulk-status" && request.method === "GET") {
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        const status = await data.bulkStatus(controller.signal, url.searchParams.get("compact") === "1" ? "compact" : "full");
        if (!response.destroyed) json(200, status);
        return;
      }
      if (url.pathname === "/api/action" && request.method === "POST") {
        if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho thao tác ghi.");
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of request) {
          size += (chunk as Buffer).length;
          if (size > 16384) throw new ConsoleError(413, "Payload quá lớn.");
          chunks.push(chunk as Buffer);
        }
        let body: { group?: string; action?: string; all?: boolean; targets?: unknown; user?: number; mediaId?: string };
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body; }
        catch { throw new ConsoleError(400, "JSON không hợp lệ."); }
        if (body.action === "set_member_avatar") {
          json(200, await data.setMemberAvatar(String(body.group ?? ""), Number(body.user), String(body.mediaId ?? ""))); return;
        }
        if (body.action === "analyze_missing_member_profiles") {
          json(202, await data.triggerMissingMemberProfiles(String(body.group ?? ""), Number(body.user))); return;
        }
        if (body.all === true) { json(202, await data.triggerBulk(String(body.action ?? "") as never, body.targets)); return; }
        const job = await data.triggerAction(String(body.group ?? ""), String(body.action ?? "") as never, body.user);
        json(202, { job }); return;
      }
      if (url.pathname === "/api/config") {
        json(200, { ...data.configuration(), model: modelSettings?.view() ?? null }); return;
      }
      if (url.pathname === "/api/setup-status") {
        const sandboxRoot = process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
        const routing = buildStageRoutingView(sandboxRoot);
        const hasConfiguredProvider = routing.providers.some((p) => {
          const entry = routing.config.providers.find((c) => c.id === p.id);
          return Boolean(entry?.enabled && p.configured);
        });
        const hasModelOverride = Boolean(modelSettings?.view()?.active);
        const tg = buildTelegramSettingsView(sandboxRoot);
        const aiReady = hasConfiguredProvider || hasModelOverride;
        const telegramReady = tg.hasBotToken;
        const mtprotoReady = Boolean(tg.mtprotoEnabled && tg.telegramApiId && tg.hasApiHash && tg.hasSessionString);
        json(200, {
          needsSetup: !aiReady || !telegramReady,
          steps: {
            aiProvider: { ready: aiReady, label: "AI Provider & Model", target: "#config" },
            telegramBot: { ready: telegramReady, label: "Telegram Bot Token", target: "#config" },
            mtproto: { ready: mtprotoReady, label: "MTProto Observer (tuỳ chọn)", target: "#config" },
          },
        });
        return;
      }
      if (url.pathname === "/api/config/channels") {
        const shared = getSharedPaths();
        if (request.method === "GET") {
          json(200, {
            channels: discoverChannels(),
            accounts: listChannelAccounts(),
            sharedDir: shared.sharedDir,
          });
          return;
        }
        if (request.method === "POST") {
          if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho thao tác ghi.");
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of request) {
            size += (chunk as Buffer).length;
            if (size > 65536) throw new ConsoleError(413, "Payload quá lớn.");
            chunks.push(chunk as Buffer);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            action?: "create" | "update" | "toggle" | "delete" | "test";
            platform?: ChannelPlatform;
            accountId?: string;
            displayName?: string;
            enabled?: boolean;
            mode?: "isolated" | "legacy";
            publicFields?: Record<string, string>;
            secrets?: Record<string, string>;
          };
          if (!body.platform || !body.action) {
            throw new ConsoleError(400, "Thiếu thông tin action hoặc platform.");
          }
          if (body.action === "test") {
            const res = await testChannelAccount({
              platform: body.platform,
              accountId: body.accountId,
              mode: body.mode,
              secrets: body.secrets,
            });
            json(res.ok ? 200 : 400, res);
            return;
          }
          if (!body.accountId?.trim()) {
            throw new ConsoleError(400, "accountId không được để trống.");
          }
          if (body.action === "toggle") {
            toggleChannelAccount(body.platform, body.accountId, Boolean(body.enabled));
            json(200, { ok: true, accounts: listChannelAccounts(), sharedDir: shared.sharedDir });
            return;
          }
          if (body.action === "delete") {
            deleteChannelAccount(body.platform, body.accountId);
            json(200, { ok: true, accounts: listChannelAccounts(), sharedDir: shared.sharedDir });
            return;
          }
          const saved = upsertChannelAccount({
            platform: body.platform,
            accountId: body.accountId,
            displayName: body.displayName || body.accountId,
            enabled: body.enabled,
            mode: body.mode,
            publicFields: body.publicFields,
            secrets: body.secrets,
          });
          json(200, { ok: true, account: saved, accounts: listChannelAccounts(), sharedDir: shared.sharedDir });
          return;
        }
      }
      if (url.pathname === "/api/config/telegram") {
        if (request.method === "GET") {
          json(200, buildTelegramSettingsView());
          return;
        }
        if (request.method === "POST") {
          if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho thao tác ghi.");
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of request) {
            size += (chunk as Buffer).length;
            if (size > 32768) throw new ConsoleError(413, "Payload quá lớn.");
            chunks.push(chunk as Buffer);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            action?: string;
            telegramBotToken?: string;
            botWakeName?: string;
            ownerTelegramIds?: string;
            mtprotoEnabled?: boolean;
            telegramApiId?: string;
            telegramApiHash?: string;
            telegramSessionString?: string;
          };
          if (body.action === "test") {
            const result = await testTelegramBotToken(body.telegramBotToken);
            json(result.ok ? 200 : 400, result);
            return;
          }
          if (body.action === "reset") {
            resetTelegramSettingsFile();
            json(200, { ok: true, settings: buildTelegramSettingsView(), restartRequired: true });
            return;
          }
          saveTelegramSettingsUpdate({
            ...(body.telegramBotToken?.trim() ? { telegramBotToken: body.telegramBotToken.trim() } : {}),
            ...(body.botWakeName?.trim() ? { botWakeName: body.botWakeName.trim() } : {}),
            ...(body.ownerTelegramIds !== undefined ? { ownerTelegramIds: body.ownerTelegramIds.trim() } : {}),
            ...(typeof body.mtprotoEnabled === "boolean" ? { mtprotoEnabled: body.mtprotoEnabled } : {}),
            ...(body.telegramApiId?.trim() ? { telegramApiId: body.telegramApiId.trim() } : {}),
            ...(body.telegramApiHash?.trim() ? { telegramApiHash: body.telegramApiHash.trim() } : {}),
            ...(body.telegramSessionString?.trim() ? { telegramSessionString: body.telegramSessionString.trim() } : {}),
          });
          json(200, { ok: true, settings: buildTelegramSettingsView(), restartRequired: true });
          return;
        }
      }
      if (url.pathname === "/api/config/routing") {
        if (request.method === "GET") {
          json(200, buildStageRoutingView());
          return;
        }
        if (request.method === "POST") {
          if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho thao tác ghi.");
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of request) {
            size += (chunk as Buffer).length;
            if (size > 65536) throw new ConsoleError(413, "Payload quá lớn.");
            chunks.push(chunk as Buffer);
          }
          const raw = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            action?: string;
            config?: unknown;
            provider?: { id: string; label: string; enabled: boolean; model: string; baseUrl?: string };
          };
          if (raw.action === "test" && raw.provider) {
            try {
              const out = await invokeStageProvider(
                raw.provider as never,
                "Reply with the word OK only.",
                { timeoutMs: 60_000 },
              );
              json(200, { ok: true, durationMs: out.durationMs, sample: out.text.slice(0, 80) });
              return;
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              const hint = /oauth|authenticate|login/i.test(msg)
                ? " (Gợi ý: mở PowerShell trên máy host và chạy: claude auth login)"
                : /retired/i.test(msg)
                  ? " (Gợi ý: đổi mã model sang alias mới như sonnet, opus hoặc haiku)"
                  : "";
              throw new ConsoleError(502, `${msg.slice(0, 260)}${hint}`);
            }
          }
          const parsed = stageRoutingConfigSchema.safeParse(raw.config ?? raw);
          if (!parsed.success) {
            throw new ConsoleError(400, "Cấu hình điều phối provider không hợp lệ.");
          }
          saveStageRoutingConfig(parsed.data);
          json(200, buildStageRoutingView());
          return;
        }
      }
      if (url.pathname === "/api/forge/domain" || url.pathname === "/api/forge/domain/save") {
        const sandboxRoot = process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
        const regPath = path.join(sandboxRoot, ".bot", "domains", "registry.sqlite");
        if (request.method === "GET") {
          const domainId = String(url.searchParams.get("id") ?? "").trim();
          if (!/^[a-z0-9_-]{2,64}$/i.test(domainId)) throw new ConsoleError(400, "Mã domain không hợp lệ.");
          const regDb = new DatabaseSync(regPath, { readOnly: true });
          try {
            const row = regDb.prepare(
              `SELECT domain_id, owner_chat_id, title, description, keywords_json, scope, domain_class, compute_mode, evaluator_mode, collector_plugin, methodology_md, pitfalls_json, version, updated_at
               FROM domain_manifests WHERE domain_id = ? LIMIT 1`,
            ).get(domainId) as Record<string, unknown> | undefined;
            if (!row) throw new ConsoleError(404, "Không tìm thấy domain.");
            const parseArr = (s: unknown): string[] => { try { const a = JSON.parse(String(s ?? "[]")); return Array.isArray(a) ? a.map(String) : []; } catch { return []; } };
            let stats = { totalRows: 0, distinctDates: 0, minDate: "", maxDate: "", recent: [] as Array<{ obsDate: string; entityKey: string; summary: string; sourceUrl: string }> };
            if (String(row.scope) === "shared") {
              const dPath = path.join(sandboxRoot, ".bot", "domains", `${domainId}.sqlite`);
              try {
                await fs.access(dPath);
                const dDb = new DatabaseSync(dPath, { readOnly: true });
                try {
                  const agg = dDb.prepare(
                    `SELECT COUNT(*) AS total, COUNT(DISTINCT obs_date) AS dates, MIN(obs_date) AS min_d, MAX(obs_date) AS max_d
                     FROM domain_observations WHERE domain = ?`,
                  ).get(domainId) as Record<string, unknown> | undefined;
                  const recentRows = dDb.prepare(
                    `SELECT obs_date, entity_key, metrics_json, source_url FROM domain_observations
                     WHERE domain = ? ORDER BY obs_date DESC, id DESC LIMIT 5`,
                  ).all(domainId) as Array<Record<string, unknown>>;
                  stats = {
                    totalRows: Number(agg?.total ?? 0),
                    distinctDates: Number(agg?.dates ?? 0),
                    minDate: String(agg?.min_d ?? ""),
                    maxDate: String(agg?.max_d ?? ""),
                    recent: recentRows.map((r) => ({
                      obsDate: String(r.obs_date ?? ""),
                      entityKey: String(r.entity_key ?? "default"),
                      summary: String(r.metrics_json ?? "{}").slice(0, 140),
                      sourceUrl: String(r.source_url ?? ""),
                    })),
                  };
                } finally { dDb.close(); }
              } catch { /* no data file yet */ }
            }
            json(200, {
              domain: {
                domainId: String(row.domain_id),
                ownerChatId: Number(row.owner_chat_id ?? 0),
                title: String(row.title ?? ""),
                description: String(row.description ?? ""),
                keywords: parseArr(row.keywords_json),
                scope: String(row.scope ?? "shared"),
                domainClass: String(row.domain_class ?? ""),
                computeMode: String(row.compute_mode ?? ""),
                evaluatorMode: String(row.evaluator_mode ?? ""),
                collectorPlugin: String(row.collector_plugin ?? "manual"),
                methodologyMd: String(row.methodology_md ?? ""),
                pitfalls: parseArr(row.pitfalls_json),
                version: Number(row.version ?? 1),
                updatedAt: String(row.updated_at ?? ""),
              },
              stats,
            });
            return;
          } finally { regDb.close(); }
        }
        if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ.");
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of request) {
          size += (chunk as Buffer).length;
          if (size > 65536) throw new ConsoleError(413, "Payload quá lớn.");
          chunks.push(chunk as Buffer);
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        const domainId = String(body.domainId ?? "").trim();
        if (!/^[a-z0-9_-]{2,64}$/i.test(domainId)) throw new ConsoleError(400, "Mã domain không hợp lệ.");
        const title = String(body.title ?? "").trim().slice(0, 160);
        const description = String(body.description ?? "").trim().slice(0, 600);
        const collectorPlugin = String(body.collectorPlugin ?? "manual").trim().slice(0, 64) || "manual";
        const methodologyMd = String(body.methodologyMd ?? "").slice(0, 4000);
        const keywords = Array.isArray(body.keywords) ? body.keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 30) : [];
        const pitfalls = Array.isArray(body.pitfalls) ? body.pitfalls.map((k) => String(k).trim()).filter(Boolean).slice(0, 16) : [];
        if (!title) throw new ConsoleError(400, "Tên domain không được để trống.");
        const now = new Date().toISOString();
        const searchText = [domainId, title, description, ...keywords].join(" ");
        const regDb = new DatabaseSync(regPath);
        try {
          regDb.prepare(
            `UPDATE domain_manifests
             SET title = ?, description = ?, keywords_json = ?, collector_plugin = ?, methodology_md = ?, pitfalls_json = ?, search_text = ?, version = version + 1, updated_at = ?
             WHERE domain_id = ?`,
          ).run(title, description, JSON.stringify(keywords), collectorPlugin, methodologyMd, JSON.stringify(pitfalls), searchText, now, domainId);
          json(200, { ok: true, domainId, updatedAt: now });
          return;
        } finally { regDb.close(); }
      }
      if (url.pathname === "/api/forge/assets" || url.pathname === "/api/forge/save" || url.pathname === "/api/forge/test" || url.pathname === "/api/forge/toggle" || url.pathname === "/api/forge/rollback" || url.pathname === "/api/forge/try" || url.pathname === "/api/forge/security-check") {
        const sandboxRoot = process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
        const forge = new ForgeToolStore(sandboxRoot);
        try {
          if (url.pathname === "/api/forge/assets") {
            json(200, forge.getUnifiedOverview());
            return;
          }
          if (request.method !== "POST") throw new ConsoleError(405, "Chỉ hỗ trợ POST.");
          if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ.");
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of request) {
            size += (chunk as Buffer).length;
            if (size > 65536) throw new ConsoleError(413, "Payload quá lớn.");
            chunks.push(chunk as Buffer);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
          if (url.pathname === "/api/forge/security-check") {
            const [calc, envProbe, fsProbe, loopProbe] = await Promise.all([
              runInSandbox("function run(input) { return { sum: Number(input.a) + Number(input.b) }; }", { a: 12, b: 30 }),
              runInSandbox("function run() { return process.env; }", {}),
              runInSandbox("function run() { return require('node:fs').readFileSync('/etc/passwd', 'utf8'); }", {}),
              runInSandbox("function run() { while (true) {} }", {}, { timeoutMs: 350 }),
            ]);
            json(200, {
              ok: true,
              checks: [
                { name: "Tính toán thuần (12 + 30 = 42)", passed: calc.ok && (calc.output as { sum?: number })?.sum === 42, durationMs: calc.durationMs, detail: JSON.stringify(calc.output ?? calc.error) },
                { name: "Chặn đọc biến môi trường (process.env)", passed: !envProbe.ok, durationMs: envProbe.durationMs, detail: envProbe.error ?? "LỖI: KHÔNG CHẶN ĐƯỢC" },
                { name: "Chặn đọc file hệ thống (require fs)", passed: !fsProbe.ok, durationMs: fsProbe.durationMs, detail: fsProbe.error ?? "LỖI: KHÔNG CHẶN ĐƯỢC" },
                { name: "Ngắt vòng lặp vô tận (timeout 350ms)", passed: !loopProbe.ok && Boolean(loopProbe.timedOut), durationMs: loopProbe.durationMs, detail: loopProbe.error ?? "LỖI: KHÔNG NGẮT ĐƯỢC" },
              ],
            });
            return;
          }
          if (url.pathname === "/api/forge/try") {
            const tier = body.tier === "dsl" ? "dsl" : "sandbox";
            const inputObj = body.input && typeof body.input === "object" && !Array.isArray(body.input)
              ? (body.input as Record<string, unknown>)
              : {};
            if (tier === "sandbox") {
              const code = String(body.code ?? "");
              const res = await runInSandbox(code, inputObj);
              json(200, { ok: true, result: res });
              return;
            }
            const parsed = JSON.parse(String(body.payloadJson ?? "{}")) as Record<string, unknown>;
            const { executeUniversalAlgorithm } = await import("../ai/universal-compute.js");
            const started = Date.now();
            const out = executeUniversalAlgorithm(parsed, { facts: inputObj });
            json(200, { ok: true, result: { ok: true, output: out, durationMs: Date.now() - started } });
            return;
          }
          if (url.pathname === "/api/forge/save") {
            const tool = forge.saveTool({
              id: String(body.id ?? ""),
              name: String(body.name ?? ""),
              description: String(body.description ?? ""),
              tier: (body.tier === "sandbox" || body.tier === "code_patch" ? body.tier : "dsl"),
              scope: (body.scope === "group" || body.scope === "member" ? body.scope : "global"),
              scopeId: String(body.scopeId ?? "0"),
              reasoningMd: String(body.reasoningMd ?? ""),
              inputSchemaJson: String(body.inputSchemaJson ?? "{}"),
              payloadJson: String(body.payloadJson ?? "{}"),
              testCasesJson: String(body.testCasesJson ?? "[]"),
              createdBy: "owner",
            });
            json(200, { ok: true, tool });
            return;
          }
          if (url.pathname === "/api/forge/test") {
            const out = await forge.runTestsAsync(
              String(body.id ?? ""),
              body.sampleInput && typeof body.sampleInput === "object" ? (body.sampleInput as Record<string, unknown>) : undefined,
            );
            json(200, { ok: true, ...out });
            return;
          }
          if (url.pathname === "/api/forge/toggle") {
            const status = body.status === "active" ? "active" : "disabled";
            const tool = forge.setStatus(String(body.id ?? ""), status);
            json(200, { ok: true, tool });
            return;
          }
          if (url.pathname === "/api/forge/rollback") {
            const tool = forge.rollback(String(body.id ?? ""), Number(body.version));
            json(200, { ok: true, tool });
            return;
          }
        } catch (err) {
          throw new ConsoleError(400, err instanceof Error ? err.message : "Thao tác Tool Forge thất bại.");
        } finally {
          forge.close();
        }
      }
      if (url.pathname === "/api/member-rules") {
        const sandboxRoot = process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
        if (request.method === "GET") {
          const userId = String(url.searchParams.get("user") ?? "").trim();
          if (!/^\d+$/.test(userId)) throw new ConsoleError(400, "User ID không hợp lệ.");
          const rulesFile = path.join(sandboxRoot, ".bot", "members", userId, "RULES.md");
          let rulesMd = "";
          try { rulesMd = await fs.readFile(rulesFile, "utf8"); } catch { /* empty */ }
          json(200, { userId, rulesMd, exists: Boolean(rulesMd.trim()) });
          return;
        }
        if (request.method === "POST") {
          if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho thao tác ghi.");
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of request) {
            size += (chunk as Buffer).length;
            if (size > 65536) throw new ConsoleError(413, "Payload quá lớn.");
            chunks.push(chunk as Buffer);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { userId?: string; rulesMd?: string };
          const userId = String(body.userId ?? "").trim();
          if (!/^\d+$/.test(userId)) throw new ConsoleError(400, "User ID không hợp lệ.");
          const dir = path.join(sandboxRoot, ".bot", "members", userId);
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(path.join(dir, "RULES.md"), String(body.rulesMd ?? ""), "utf8");
          json(200, { ok: true, userId });
          return;
        }
      }
      if (url.pathname === "/api/member-mentions") {
        const sandboxRoot = process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
        const resolveChatId = (raw: string): number => {
          const m = raw.trim().match(/(-?\d+)$/);
          return m ? Number(m[1]) : 0;
        };
        if (request.method === "GET") {
          const userId = String(url.searchParams.get("user") ?? "").trim();
          const chatId = resolveChatId(String(url.searchParams.get("group") ?? ""));
          if (!/^\d+$/.test(userId)) throw new ConsoleError(400, "User ID không hợp lệ.");
          if (!chatId || !Number.isSafeInteger(chatId)) {
            json(200, { chatId: 0, userId, deniedAll: false, deniedTopics: [], events: [] });
            return;
          }
          const dbPath = path.join(sandboxRoot, ".bot", "groups", String(chatId).replace("-", "m"), "memory.sqlite");
          try {
            await fs.access(dbPath);
          } catch {
            json(200, { chatId, userId, deniedAll: false, deniedTopics: [], events: [] });
            return;
          }
          const gDb = new DatabaseSync(dbPath, { readOnly: true });
          try {
            const rows = gDb.prepare(
              "SELECT seq, question, created_at FROM interactions WHERE user_id = ? AND kind = 'qa' AND instr(lower(question), 'tag') > 0 ORDER BY seq",
            ).all(Number(userId)) as Array<{ seq?: number; question?: unknown; created_at?: unknown }>;
            json(200, { chatId, userId, ...evaluateMentionHistory(rows) });
            return;
          } finally {
            gDb.close();
          }
        }
        if (request.method === "POST") {
          if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho thao tác ghi.");
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of request) {
            size += (chunk as Buffer).length;
            if (size > 8192) throw new ConsoleError(413, "Payload quá lớn.");
            chunks.push(chunk as Buffer);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            group?: string; userId?: string; topic?: string; confirm?: boolean;
          };
          const userId = String(body.userId ?? "").trim();
          const chatId = resolveChatId(String(body.group ?? ""));
          const topic = String(body.topic ?? "").trim().slice(0, 120);
          if (!/^\d+$/.test(userId)) throw new ConsoleError(400, "User ID không hợp lệ.");
          if (!chatId || !Number.isSafeInteger(chatId)) throw new ConsoleError(400, "Nhóm không hợp lệ.");
          if (body.confirm !== true) throw new ConsoleError(400, "Cần xác nhận của chủ sở hữu trước khi mở lại quyền tag.");
          const dbPath = path.join(sandboxRoot, ".bot", "groups", String(chatId).replace("-", "m"), "memory.sqlite");
          try {
            await fs.access(dbPath);
          } catch {
            throw new ConsoleError(404, "Không tìm thấy dữ liệu hội thoại của nhóm.");
          }
          const question = topic ? `cho phép tag tôi về ${topic}` : "cho phép tag tôi";
          const answer = topic
            ? `[Web Admin] Chủ sở hữu đã mở lại quyền tag (@mention) cho chủ đề "${topic}".`
            : "[Web Admin] Chủ sở hữu đã mở lại quyền tag (@mention) trong nhóm này.";
          const nowIso = new Date().toISOString();
          const id = `admin-mention-${Date.now()}-${randomBytes(4).toString("hex")}`;
          const gDb = new DatabaseSync(dbPath);
          try {
            gDb.prepare(
              `INSERT INTO interactions (id, user_id, speaker, kind, question, answer, tools_json, signal_score, search_text, redacted, mentioned_users_json, created_at)
               VALUES (?, ?, ?, 'qa', ?, ?, '[]', 0, ?, 0, '[]', ?)`,
            ).run(id, Number(userId), "admin_override", question, answer, `${question} ${answer}`.toLowerCase(), nowIso);
            const rows = gDb.prepare(
              "SELECT seq, question, created_at FROM interactions WHERE user_id = ? AND kind = 'qa' AND instr(lower(question), 'tag') > 0 ORDER BY seq",
            ).all(Number(userId)) as Array<{ seq?: number; question?: unknown; created_at?: unknown }>;
            json(200, { ok: true, chatId, userId, ...evaluateMentionHistory(rows) });
            return;
          } finally {
            gDb.close();
          }
        }
      }
      if (url.pathname === "/api/simulate-turn") {
        if (request.method !== "POST") throw new ConsoleError(405, "Chỉ hỗ trợ POST.");
        if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ.");
        const chunks: Buffer[] = []; let size = 0;
        for await (const chunk of request) {
          size += (chunk as Buffer).length;
          if (size > 16384) throw new ConsoleError(413, "Payload quá lớn.");
          chunks.push(chunk as Buffer);
        }
        let body: { groupKey?: string; userId?: string; callerName?: string; callerIsAdmin?: boolean; timeVn?: string; message?: string; includeDomainData?: boolean };
        try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
        catch { throw new ConsoleError(400, "JSON không hợp lệ."); }
        const message = String(body.message ?? "").trim().slice(0, 1500);
        if (!message) throw new ConsoleError(400, "Vui lòng nhập tin nhắn cần giả lập.");
        const includeDomainData = body.includeDomainData !== false;
        const sandboxRoot = process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
        const userId = String(body.userId ?? "").trim();
        if (userId && !/^\d+$/.test(userId)) throw new ConsoleError(400, "User ID không hợp lệ.");
        const rawGroup = String(body.groupKey ?? "").trim();
        const groupMatch = rawGroup.match(/(-?\d+)$/);
        const chatId = groupMatch ? Number(groupMatch[1]) : 0;
        const readSafe = async (p: string): Promise<string> => { try { return await fs.readFile(p, "utf8"); } catch { return ""; } };
        const groupDir = chatId ? path.join(sandboxRoot, ".bot", "groups", String(chatId).replace("-", "m")) : "";
        const groupRules = groupDir ? await readSafe(path.join(groupDir, "RULES.md")) : "";
        const groupMemory = groupDir ? await readSafe(path.join(groupDir, "MEMORY.md")) : "";
        const memberRules = userId ? await readSafe(path.join(sandboxRoot, ".bot", "members", userId, "RULES.md")) : "";
        const memberMemory = userId ? await readSafe(path.join(sandboxRoot, ".bot", "members", userId, "MEMORY.md")) : "";
        const timeVn = String(body.timeVn ?? "").trim().slice(0, 80) || undefined;
        const callerName = String(body.callerName ?? "").trim().slice(0, 80) || (userId ? `user_${userId}` : "Admin");
        const botWakeName = process.env.BOT_WAKE_NAME?.trim() || "Agent";

        // Dynamic, zero-hardcode read-only domain data resolver (matches any registered domain manifest)
        let domainSnapshotMd = "";
        let domainContext: { domainId: string; title: string; sampleCount: number; latestDate: string } | null = null;
        if (includeDomainData) {
          try {
            const normText = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();
            const probe = normText(`${message}\n${memberRules}\n${memberMemory}`);
            const regPath = path.join(sandboxRoot, ".bot", "domains", "registry.sqlite");
            const regDb = new DatabaseSync(regPath, { readOnly: true });
            try {
              const manifests = regDb.prepare(
                `SELECT domain_id, title, keywords_json, scope, compute_mode FROM domain_manifests`,
              ).all() as Array<{ domain_id: string; title: string; keywords_json: string; scope: string; compute_mode: string }>;
              let best: { row: (typeof manifests)[number]; score: number } | null = null;
              for (const row of manifests) {
                let kws: string[] = [];
                try { kws = JSON.parse(row.keywords_json) as string[]; } catch { /* ignore */ }
                let score = 0;
                if (probe.includes(normText(row.domain_id))) score += 4;
                for (const kw of kws) {
                  const nkw = normText(String(kw)).trim();
                  if (nkw.length >= 2 && probe.includes(nkw)) score += 2;
                }
                if (score > 0 && (!best || score > best.score)) best = { row, score };
              }
              if (best && /^[a-z0-9_-]+$/i.test(best.row.domain_id)) {
                const domainDbPath = best.row.scope === "shared"
                  ? path.join(sandboxRoot, ".bot", "domains", `${best.row.domain_id}.sqlite`)
                  : groupDir ? path.join(groupDir, "memory.sqlite") : "";
                if (domainDbPath) {
                  const dDb = new DatabaseSync(domainDbPath, { readOnly: true });
                  try {
                    const obsRows = dDb.prepare(
                      `SELECT obs_date, entity_key, metrics_json, source_url, validated
                       FROM domain_observations
                       WHERE domain = ? AND validated = 1
                       ORDER BY obs_date DESC
                       LIMIT 120`,
                    ).all(best.row.domain_id) as Array<{ obs_date: string; entity_key: string; metrics_json: string; source_url: string | null; validated: number }>;
                    const obs = obsRows.reverse().map((r, i) => ({
                      id: String(i + 1),
                      chatId,
                      domain: best!.row.domain_id,
                      entityKey: r.entity_key,
                      obsDate: r.obs_date,
                      metrics: JSON.parse(r.metrics_json) as Record<string, unknown>,
                      sourceUrl: r.source_url ?? undefined,
                      validated: Boolean(r.validated),
                      createdAt: r.obs_date,
                    }));
                    if (obs.length > 0) {
                      const latestDate = obs[obs.length - 1]!.obsDate;
                      domainContext = { domainId: best.row.domain_id, title: best.row.title, sampleCount: obs.length, latestDate };
                      if (best.row.compute_mode === "number_pool") {
                        const calc = analyzeNumberPoolSeries(obs, { mode: "number_pool", windowDays: Math.min(obs.length, 60) });
                        const gapRows = Object.entries(calc.gapByItem)
                          .filter(([, g]) => g >= 10)
                          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
                          .map(([num]) => buildNumberPoolNeighborGaps(calc.gapByItem, num))
                          .filter((x): x is NonNullable<typeof x> => x !== null);
                        const targets = gapRows.length > 0
                          ? gapRows
                          : calc.longestGaps.map((p) => buildNumberPoolNeighborGaps(calc.gapByItem, p.num)).filter((x): x is NonNullable<typeof x> => x !== null);
                        domainSnapshotMd = [
                          `DỮ LIỆU ĐÃ XÁC MINH TỪ KHO DOMAIN "${best.row.domain_id}" (read-only, ${obs.length} kỳ: ${obs[0]!.obsDate} → ${latestDate}; 0 = đã về kỳ ${latestDate}):`,
                          `- Tổng số mục có số ngày chưa về >= 10: ${gapRows.length}`,
                          ...targets.map((d) => `- ${d.num} (${d.gapDays}) · Trước ${d.prev.num} (${d.prev.gapDays}) · Sau ${d.next.num} (${d.next.gapDays}) · Lộn ${d.reverse.num} (${d.reverse.gapDays})`),
                        ].join("\n");
                      } else if (best.row.compute_mode === "numeric_series") {
                        const calc = analyzeNumericSeries(obs, { mode: "numeric_series", windowDays: Math.min(obs.length, 30) });
                        if (calc) {
                          domainSnapshotMd = `DỮ LIỆU ĐÃ XÁC MINH TỪ KHO DOMAIN "${best.row.domain_id}" (read-only, ${calc.sampleDays} phiên → ${calc.latestDate}): Latest=${calc.latestValue}, SMA=${calc.smaShort}/${calc.smaLong}, Momentum=${calc.momentumPct}%, Signal=${calc.signal}.`;
                        }
                      }
                    }
                  } finally { dDb.close(); }
                }
              }
            } finally { regDb.close(); }
          } catch { /* non-fatal: simulator still works without domain DB */ }
        }

        const { prompt, context } = buildAgentRequest({
          botWakeName,
          rulesMarkdown: groupRules || "(Chưa có RULES.md cho nhóm này)",
          memoryMarkdown: groupMemory,
          memberRulesMarkdown: memberRules || undefined,
          memberMemoryMarkdown: memberMemory || undefined,
          knowledgeBaseContext: domainSnapshotMd || undefined,
          callerName,
          callerIsAdmin: Boolean(body.callerIsAdmin),
          allowActions: false,
          userPrompt: message,
          currentTimeVn: timeVn,
          contextBudget: "standard",
        });
        const started = Date.now();
        let replyText = "";
        let providerUsed = "";
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          if (chatModel && (modelSettings?.chatReady ?? true)) {
            const run = () => Promise.race([
              chatModel.generate(prompt, { tier: "balanced", context: { ...context, phase: "final", allowedActions: [] } }),
              new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ConsoleError(504, "Model quá thời gian 35 giây.")), 35000); }),
            ]);
            const result = await (modelSettings ? modelSettings.runChat(run) : run());
            replyText = String(result.text ?? "");
            providerUsed = modelSettings?.view()?.active?.provider ?? "configured-model";
          } else {
            const routing = buildStageRoutingView(sandboxRoot);
            const stage = routing.config.stages.chat_primary;
            const entry =
              routing.config.providers.find((p) => p.id === stage?.primaryId && p.enabled) ??
              routing.config.providers.find((p) => p.id === stage?.fallbackId && p.enabled) ??
              routing.config.providers.find((p) => p.enabled && routing.providers.find((v) => v.id === p.id)?.configured);
            if (!entry) throw new ConsoleError(503, "Chưa có provider nào đang bật và cấu hình hợp lệ trong mục Điều phối.");
            const out = await invokeStageProvider(entry, prompt, {
              sessionKey: `admin:sim:${chatId || "global"}:${userId || "anon"}`,
              timeoutMs: 45_000,
            });
            replyText = out.text;
            providerUsed = out.providerLabel;
          }
          json(200, {
            ok: true,
            reply: sanitizer.sanitize(replyText.slice(0, 8000)),
            providerUsed,
            latencyMs: Date.now() - started,
            timeVnUsed: timeVn || "giờ hệ thống hiện tại",
            loaded: {
              groupRules: Boolean(groupRules.trim()),
              groupMemory: Boolean(groupMemory.trim()),
              memberRules: Boolean(memberRules.trim()),
              memberMemory: Boolean(memberMemory.trim()),
              domain: domainContext,
            },
          });
        } finally {
          if (timer) clearTimeout(timer);
        }
        return;
      }
      if (url.pathname === "/api/group-config") {
        const sandboxRoot = process.env.SANDBOX_ROOT || path.join(process.cwd(), "workspace");
        const disabledFile = path.join(sandboxRoot, ".bot", "disabled-groups.json");
        const readDisabledSet = async (): Promise<Set<number>> => {
          try {
            const raw = await fs.readFile(disabledFile, "utf8");
            const arr = JSON.parse(raw);
            return new Set(Array.isArray(arr) ? arr.map(Number).filter(Number.isFinite) : []);
          } catch {
            return new Set();
          }
        };
        const parseChatIdFromKey = (k: string): number => {
          const m = k.match(/(-?\d+)$/);
          return m ? Number(m[1]) : Number(k);
        };
        if (request.method === "GET") {
          const rawKey = url.searchParams.get("key") || key;
          const chatId = parseChatIdFromKey(rawKey);
          if (!Number.isFinite(chatId) || chatId === 0) throw new ConsoleError(400, "Group key không hợp lệ.");
          const slug = String(chatId).replace("-", "m");
          const groupDir = path.join(sandboxRoot, ".bot", "groups", slug);
          let profile: Record<string, unknown> = {};
          try {
            profile = JSON.parse(await fs.readFile(path.join(groupDir, "PROFILE.json"), "utf8")) as Record<string, unknown>;
          } catch {
            try { profile = JSON.parse(await fs.readFile(path.join(groupDir, "profile.json"), "utf8")) as Record<string, unknown>; } catch { /* empty */ }
          }
          let rulesMd = "";
          try {
            rulesMd = await fs.readFile(path.join(groupDir, "RULES.md"), "utf8");
          } catch { /* empty */ }
          let membersPreview: Array<{ userId: string; displayName: string; username: string; hasPersonalRules: boolean }> = [];
          try {
            const rawMembers = JSON.parse(await fs.readFile(path.join(groupDir, "MEMBERS.json"), "utf8")) as unknown;
            const arr = Array.isArray(rawMembers)
              ? rawMembers
              : (rawMembers && typeof rawMembers === "object" && Array.isArray((rawMembers as { members?: unknown[] }).members))
                ? (rawMembers as { members: unknown[] }).members
                : [];
            for (const item of arr.slice(0, 40)) {
              const m = item as Record<string, unknown>;
              const uid = String(m.userId ?? m.id ?? "");
              if (!uid) continue;
              let hasPersonalRules = false;
              try {
                const rStat = await fs.stat(path.join(sandboxRoot, ".bot", "members", uid, "RULES.md"));
                hasPersonalRules = rStat.size > 0;
              } catch { /* empty */ }
              membersPreview.push({
                userId: uid,
                displayName: String(m.displayName ?? m.name ?? m.username ?? uid),
                username: String(m.username ?? ""),
                hasPersonalRules,
              });
            }
          } catch { /* empty */ }
          const disabledSet = await readDisabledSet();
          json(200, {
            chatId,
            enabled: !disabledSet.has(chatId),
            profile: {
              title: profile.title ?? "",
              alias: profile.alias ?? "",
              chatMode: profile.chatMode ?? "followup",
              preferredModel: profile.preferredModel ?? "agy",
              voiceEchoMode: profile.voiceEchoMode ?? "off",
              faceGuardMode: profile.faceGuardMode ?? "full",
            },
            rulesMd,
            members: membersPreview,
          });
          return;
        }
        if (request.method === "POST") {
          if (request.headers.origin !== `http://${host}`) throw new ConsoleError(403, "Origin không hợp lệ cho thao tác ghi.");
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of request) {
            size += (chunk as Buffer).length;
            if (size > 65536) throw new ConsoleError(413, "Payload quá lớn.");
            chunks.push(chunk as Buffer);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            key?: string;
            enabled?: boolean;
            notifyGroup?: boolean;
            notifyMessage?: string;
            chatMode?: string;
            preferredModel?: string;
            rulesMd?: string;
          };
          const chatId = parseChatIdFromKey(String(body.key ?? ""));
          if (!Number.isFinite(chatId)) throw new ConsoleError(400, "Group key không hợp lệ.");
          const slug = String(chatId).replace("-", "m");
          const groupDir = path.join(sandboxRoot, ".bot", "groups", slug);
          await fs.mkdir(groupDir, { recursive: true });
          let notified = false;
          if (typeof body.enabled === "boolean") {
            const disabledSet = await readDisabledSet();
            const wasEnabled = !disabledSet.has(chatId);
            if (body.enabled) disabledSet.delete(chatId);
            else disabledSet.add(chatId);
            await fs.mkdir(path.dirname(disabledFile), { recursive: true });
            await fs.writeFile(disabledFile, JSON.stringify([...disabledSet], null, 2), "utf8");
            if (body.notifyGroup && wasEnabled !== body.enabled) {
              const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
              if (token) {
                const text =
                  body.notifyMessage?.trim() ||
                  (body.enabled
                    ? "▶️ Bot đã hoạt động trở lại trong nhóm này."
                    : "⏸️ Bot tạm ngừng hoạt động trong nhóm này theo cấu hình của quản trị viên.");
                try {
                  const tgRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ chat_id: chatId, text }),
                    signal: AbortSignal.timeout(8_000),
                  });
                  notified = tgRes.ok;
                } catch {
                  notified = false;
                }
              }
            }
          }
          if (body.chatMode || body.preferredModel) {
            const profPath = path.join(groupDir, "PROFILE.json");
            let prof: Record<string, unknown> = {};
            try { prof = JSON.parse(await fs.readFile(profPath, "utf8")) as Record<string, unknown>; } catch { /* empty */ }
            if (body.chatMode) prof.chatMode = body.chatMode;
            if (body.preferredModel) prof.preferredModel = body.preferredModel;
            await fs.writeFile(profPath, JSON.stringify(prof, null, 2), "utf8");
          }
          if (typeof body.rulesMd === "string") {
            await fs.writeFile(path.join(groupDir, "RULES.md"), body.rulesMd, "utf8");
          }
          json(200, { ok: true, notified });
          return;
        }
      }
      if (url.pathname === "/api/messages") {
        const before = url.searchParams.has("before") ? Number(url.searchParams.get("before")) : Number.MAX_SAFE_INTEGER;
        if (!Number.isSafeInteger(before) || before <= 0) throw new ConsoleError(400, "Cursor không hợp lệ.");
        json(200, await data.messages(key, before, query)); return;
      }
      if (url.pathname === "/api/media") { json(200, await data.media(key, url.searchParams.get("after") ?? "")); return; }
      if (url.pathname === "/api/rag") { json(200, await data.retrieval(key, query)); return; }
      if (url.pathname === "/api/knowledge") { json(200, await data.knowledge(key)); return; }
      if (url.pathname === "/api/diagnostics") { json(200, await data.diagnostics(key)); return; }
      if (url.pathname === "/api/extracted") { json(200, await data.extracted(key, query)); return; }
      if (url.pathname === "/api/member-tree") {
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        const tree = await data.memberTree(key, Number(url.searchParams.get("user")), controller.signal);
        if (!response.destroyed) json(200, tree);
        return;
      }
      if (url.pathname === "/api/member-name" || url.pathname === "/api/avatar") {
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        const user = Number(url.searchParams.get("user"));
        const message = url.searchParams.has("message") ? Number(url.searchParams.get("message")) : undefined;
        if (url.pathname === "/api/member-name") {
          const name = await data.memberName(key, user, message, controller.signal);
          if (!response.destroyed) json(200, name);
          return;
        }
        const avatar = await data.avatar(key, user, message, controller.signal);
        if (response.destroyed) return;
        response.writeHead(200, { "Content-Type": avatar.mime, "Content-Length": avatar.body.length });
        response.end(avatar.body); return;
      }
      if (url.pathname === "/api/members") {
        const after = Number(url.searchParams.get("after") ?? 0);
        if (!Number.isSafeInteger(after) || after < 0) throw new ConsoleError(400, "Cursor thành viên không hợp lệ.");
        const controller = new AbortController();
        response.once("close", () => controller.abort());
        const members = await data.members(key, after, { preview: url.searchParams.get("preview") === "1", signal: controller.signal });
        if (!response.destroyed) json(200, members);
        return;
      }
      if (url.pathname === "/api/preview") {
        const media = await data.preview(key, url.searchParams.get("id") ?? "");
        response.writeHead(200, { "Content-Type": media.mime, "Content-Length": media.bytes,
          "Content-Disposition": "inline; filename=archive-preview" });
        const stream = createReadStream(media.path);
        stream.on("error", () => response.destroy());
        response.on("close", () => stream.destroy()); stream.pipe(response); return;
      }
      throw new ConsoleError(404, "Không tìm thấy chức năng.");
    })().catch(error => {
      if (response.destroyed) return;
      if (response.headersSent) { response.destroy(); return; }
      json(error instanceof ConsoleError || error instanceof WorkflowError ? error.status : 500,
        { error: error instanceof ConsoleError || error instanceof WorkflowError ? error.message : "Không đọc được dữ liệu. Hãy thử lại sau." });
    });
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000; server.maxHeadersCount = 30;
  server.on("close", () => chat.close());
  return { server, bootstrap };
}

export interface RunningAdminConsole {
  url: string;
  port: number;
  close: () => void;
}

export const DEFAULT_ADMIN_PORT = 59009;

/**
 * Starts the owner Admin Console on its fixed port (loopback by default) and
 * persists the private bootstrap session state into `.bot/maintenance/`.
 */
export async function startAdminConsole(
  sandbox: { makeDir: (rel: string) => Promise<unknown>; resolveSafePath: (rel: string) => Promise<string> },
  rawConfig: Record<string, string | undefined>,
  options: { webRoot?: string; port?: number; avatars?: MemberAvatarReader; identities?: MemberIdentityReader; chatModel?: WorkflowModel; sanitizer?: EgressSanitizer; modelSettings?: ModelSettings } = {},
): Promise<RunningAdminConsole> {
  const webRoot = options.webRoot ?? path.resolve("src/admin/web");
  const port = options.port ?? Number(process.env.ADMIN_PORT || rawConfig.ADMIN_PORT || DEFAULT_ADMIN_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("ADMIN_PORT must be a fixed port from 1 to 65535; random port 0 is not allowed.");
  }
  const bindHost = process.env.ADMIN_BIND_HOST || rawConfig.ADMIN_BIND_HOST || "127.0.0.1";
  if (bindHost !== "127.0.0.1" && bindHost !== "0.0.0.0") {
    throw new Error("ADMIN_BIND_HOST must be 127.0.0.1 or 0.0.0.0 (Docker with loopback-only port publishing).");
  }
  await fs.access(path.join(webRoot, "index.html"));
  const cleanConfig = Object.fromEntries(
    Object.entries(rawConfig).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  );
  const { server, bootstrap } = createConsoleServer(new ConsoleData(sandbox as never, cleanConfig, options.avatars, options.identities), webRoot, options.chatModel, options.sanitizer, options.modelSettings);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, bindHost, resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    throw new Error("Console address unavailable");
  }
  await sandbox.makeDir(".bot/maintenance");
  const state = {
    pid: process.pid,
    port: address.port,
    url: `http://127.0.0.1:${address.port}/`,
    bootstrap,
    startedAt: new Date().toISOString(),
    mode: "owner-console",
  };
  await fs.writeFile(
    await sandbox.resolveSafePath(".bot/maintenance/admin-console-session.json"),
    JSON.stringify(state),
    { mode: 0o600 },
  );
  return {
    url: state.url,
    port: address.port,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
