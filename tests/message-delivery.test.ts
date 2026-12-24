import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { aiActionSchema } from "../src/ai/action-schema.js";
import { createMessageDeliveryState } from "../src/ai/message-delivery.js";
import { SandboxFs } from "../src/security/sandbox-fs.js";
import { AdminGuard } from "../src/security/admin-guard.js";
import { AuditLogger } from "../src/security/audit-logger.js";
import { KnowledgeStore } from "../src/storage/knowledge-store.js";
import { MemberRosterStore } from "../src/storage/member-roster.js";
import { GroupPublisher } from "../src/telegram/publisher.js";
import { ActionExecutor } from "../src/telegram/action-executor.js";
import type { ActionExecutionContext } from "../src/telegram/actions/types.js";

const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });
async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "message-delivery-")); dirs.push(dir);
  const sandbox = new SandboxFs(dir); await sandbox.ensureRoot();
  const store = new KnowledgeStore(sandbox), roster = new MemberRosterStore(sandbox);
  await roster.recordMember(-100, { userId: 101, displayName: "Niko", username: "niko_test" });
  await roster.recordMember(-100, { userId: 202, displayName: "🧑‍🔧 Mira" });
  await roster.recordMember(-200, { userId: 303, displayName: "Other group" });
  const guard = new AdminGuard({ ownerIds: new Set(), allowedGroupIds: new Set([-100]), cacheTtlMs: 0, memberCooldownMs: 0 });
  const publisher = new GroupPublisher(sandbox, guard);
  const executor = new ActionExecutor(sandbox, store, publisher, new AuditLogger(sandbox), undefined, undefined, undefined, undefined, undefined, undefined, roster);
  const sendMessage = vi.fn(async () => ({ message_id: 20 + sendMessage.mock.calls.length }));
  const getChatMember = vi.fn(async (_chat: number, id: number) => ({ status: id === 999 ? "administrator" : "member" }));
  const ctx: ActionExecutionContext = { api: { sendMessage, getChatMember } as any, botId: 999, chatId: -100, topicId: 7, messageId: 800, isGroupChat: true,
    userId: 101, displayName: "Requester", role: "member", allowedActions: ["get_group_members", "send_messages"], messageDelivery: createMessageDeliveryState(), onTextPublished: vi.fn() };
  const action = aiActionSchema.parse({ type: "send_messages", messages: [
    { text: "Good afternoon!", mentionUserIds: [101] }, { text: "Good to see you!", mentionUserIds: [202] },
  ] });
  ctx.authorizedActions = [action];
  return { executor, ctx, action, sendMessage, getChatMember, roster };
}

it("supports a general separate-message action with structured mentions", () => {
  expect(aiActionSchema.safeParse({ type: "send_messages", messages: [
    { text: "Have a good afternoon!", mentionUserIds: [101] },
    { text: "Good to see you!", mentionUserIds: [202] },
  ] }).success).toBe(true);
});

it("sends distinct verified mentions including Unicode names without usernames and preserves topic", async () => {
  const f = await fixture();
  const result = await f.executor.executeAll([f.action], f.ctx);
  expect(result.results).toEqual([{ tool: "send_messages", status: "success" }]);
  expect(f.sendMessage.mock.calls.map(call => (call as unknown[])[1])).toEqual(["@niko_test\nGood afternoon!", "🧑‍🔧 Mira\nGood to see you!"]);
  for (const [index, call] of f.sendMessage.mock.calls.entries()) {
    const [, text, options] = call as unknown as [number, string, { entities: any[]; message_thread_id: number }];
    expect(options.message_thread_id).toBe(7);
    const entity = options.entities[0];
    expect(entity.user.id).toBe([101, 202][index]);
    expect(text.slice(entity.offset, entity.offset + entity.length)).toBe(text.split("\n")[0]);
  }
  expect(f.ctx.onTextPublished).toHaveBeenCalledTimes(2);
});

it("lists only this group's known roster with pagination and coverage limits", async () => {
  const f = await fixture();
  const result = await f.executor.executeAll([{ type: "get_group_members", offset: 0, limit: 1 }], f.ctx);
  const output = JSON.parse(result.observations[0]!.output);
  expect(output.members.map((m: any) => m.userId)).toEqual([101]);
  expect(output.nextOffset).toBe(1);
  expect(output.coverage).toContain("may omit");
});

it.each(["unauthorized", "foreign", "departed", "membership_failure", "publisher_denied"])("does not send on %s", async mode => {
  const f = await fixture();
  if (mode === "unauthorized") f.ctx.authorizedActions = [];
  if (mode === "foreign" && f.action.type === "send_messages") f.action.messages[1]!.mentionUserIds = [303];
  if (mode === "departed") f.getChatMember.mockResolvedValue({ status: "left" });
  if (mode === "membership_failure") f.getChatMember.mockRejectedValue(new Error("lookup failed"));
  if (mode === "publisher_denied") f.getChatMember.mockResolvedValue({ status: "member" });
  const result = await f.executor.executeAll([f.action], f.ctx);
  expect(result.results[0]?.status).not.toBe("success");
  expect(f.sendMessage).not.toHaveBeenCalled();
  expect(f.ctx.onTextPublished).not.toHaveBeenCalled();
});

it("stops on an uncertain send and never repeats its attempted items in later rounds", async () => {
  const f = await fixture();
  f.sendMessage.mockResolvedValueOnce({ message_id: 21 }).mockRejectedValueOnce(new Error("timeout"));
  const result = await f.executor.executeAll([f.action], f.ctx);
  expect(result.results).toEqual([{ tool: "send_messages", status: "partial" }]);
  expect(JSON.parse(result.observations[0]!.output)).toMatchObject({ delivered: 1, complete: false });
  await f.executor.executeAll([f.action], f.ctx);
  const reworded = aiActionSchema.parse({ type: "send_messages", messages: [{ text: "A differently worded retry", mentionUserIds: [202] }] });
  f.ctx.authorizedActions = [reworded];
  await f.executor.executeAll([reworded], f.ctx);
  expect(f.sendMessage).toHaveBeenCalledTimes(2);
  expect(f.ctx.messageDelivery!.delivered).toHaveLength(1);
  const restarted = { ...f.ctx, messageDelivery: createMessageDeliveryState(), attemptedActionKeys: new Set<string>() };
  await f.executor.executeAll([reworded], restarted);
  expect(f.sendMessage).toHaveBeenCalledTimes(2);
});

it("does not redeliver confirmed messages after a fresh execution context", async () => {
  const f = await fixture();
  await f.executor.executeAll([f.action], f.ctx);
  const restarted = { ...f.ctx, messageDelivery: createMessageDeliveryState(), attemptedActionKeys: new Set<string>() };
  const result = await f.executor.executeAll([f.action], restarted);
  expect(f.sendMessage).toHaveBeenCalledTimes(2);
  expect(result.results[0]?.status).toBe("failed");
});

it("caps attempts across tool rounds and never sends after the turn deadline", async () => {
  const f = await fixture();
  const ten = aiActionSchema.parse({ type: "send_messages", messages: Array.from({ length: 10 }, (_, i) => ({ text: `Part ${i}`, mentionUserIds: [] })) });
  f.ctx.authorizedActions = [ten, f.action];
  await f.executor.executeAll([ten], f.ctx);
  await f.executor.executeAll([f.action], f.ctx);
  expect(f.sendMessage).toHaveBeenCalledTimes(10);
  f.ctx.messageDelivery = createMessageDeliveryState(); f.ctx.deadlineMs = Date.now() - 1;
  await f.executor.executeAll([f.action], f.ctx);
  expect(f.sendMessage).toHaveBeenCalledTimes(10);
});
