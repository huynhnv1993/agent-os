import type { SandboxFs } from "../security/sandbox-fs.js";
import type { EgressSanitizer } from "../security/egress-sanitizer.js";
import type { AppConfig } from "../config/env.js";
import { ConsoleData } from "../admin/console-data.js";
import { createWorkflowAdapters } from "../admin/workflows.js";
import { WorkflowStore, type PublishedWorkflow } from "../workflows/store.js";
import { parseScope, WorkflowError } from "../workflows/definition.js";
import { runWorkflow } from "../workflows/runner.js";
import type { WorkflowModel } from "../workflows/model.js";

/** Only prepares a text answer. The caller retains queue, mute, verification and delivery gates. */
export async function prepareWorkflowAnswer(input: { sandbox: SandboxFs; config: AppConfig; ai: WorkflowModel;
  sanitizer: EgressSanitizer; chatId: number; query: string; pinned?: PublishedWorkflow }) {
  const store = new WorkflowStore(input.sandbox), active = input.pinned ?? await store.active(`bot:${input.chatId}`, "answer");
  if (!active) return null;
  if (active.definition.kind !== "answer" || parseScope(active.definition.scope).chatId !== input.chatId) {
    throw new WorkflowError(403, "Quy trình không thuộc nhóm nhận câu hỏi.");
  }
  const adapters = createWorkflowAdapters(new ConsoleData(input.sandbox, {
    DISABLED_GROUP_IDS: [...(input.config.disabledGroupIds ?? [])].join(","), ALLOWED_GROUP_IDS: [...input.config.allowedGroupIds].join(","),
  }), input.ai, input.sanitizer);
  await adapters.authorize(active.definition.scope);
  const run = await store.createRun(active.definition, "live", active.version);
  const result = await runWorkflow(active.definition, { mode: "answer", query: input.query }, adapters);
  run.status = result.status === "completed" ? "running" : "failed"; run.trace = result.trace; delete run.current;
  run.detail = result.status === "completed" ? "Đã chuẩn bị câu trả lời; chưa xác nhận gửi Telegram." : "Chưa tạo được câu trả lời; chưa gửi Telegram.";
  await store.saveRun(run);
  if (result.status !== "completed") throw new WorkflowError(409, "Quy trình trả lời chưa hoàn tất.");
  return { answer: result.answer, version: active.version,
    authorize: () => adapters.authorize(active.definition.scope),
    finish: async (delivered: boolean) => { run.status = delivered ? "completed" : "failed";
      run.detail = delivered ? "Đã kiểm tra câu trả lời và nhận biên nhận gửi Telegram." : "Chưa xác nhận gửi Telegram; không tự gửi lại.";
      await store.saveRun(run); },
  };
}
