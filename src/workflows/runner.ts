import { randomUUID } from "node:crypto";
import { parseWorkflow, retrievalConfig, validateWorkflow, workflowDigest, WorkflowError, type RetrievalConfig, type WorkflowDefinition, type WorkflowNode } from "./definition.js";

export interface WorkflowTrace { id: string; type: string; status: "done" | "simulated" | "skipped" | "waiting" | "error" | "blocked"; count: number; durationMs: number; detail: string }
export interface WorkflowResult { id: string; at: string; mode: "simulate" | "answer"; digest: string; status: "completed" | "failed"; trace: WorkflowTrace[]; answer: string }
export interface WorkflowAdapters {
  retrieve: (scope: string, query: string, config: RetrievalConfig) => Promise<{ count: number; context: string }>;
  generate?: (query: string, context: string, instructions: string) => Promise<string>;
}
/** Shared traversal for preview and real answers. It never invokes data-write adapters or sends messages. */
export async function runWorkflow(definition: WorkflowDefinition, input: { mode: "simulate" | "answer"; query: string }, adapters: WorkflowAdapters): Promise<WorkflowResult> {
  const flow = parseWorkflow(definition), errors = validateWorkflow(flow);
  if (errors.length) throw new WorkflowError(400, errors.join(" "));
  if (input.mode === "answer" && flow.kind !== "answer") throw new WorkflowError(400, "Luồng dữ liệu cần chạy qua worker.");
  if (flow.kind === "answer" && (!input.query.trim() || input.query.length > 500)) throw new WorkflowError(400, "Nhập câu hỏi từ 1 đến 500 ký tự.");
  const result: WorkflowResult = { id: randomUUID(), at: new Date().toISOString(), mode: input.mode,
    digest: workflowDigest(flow), status: "completed", trace: [], answer: "" };
  const nodes = new Map(flow.nodes.map(node => [node.id, node]));
  let current: string | undefined = flow.entry, evidence = { count: 0, context: "" };
  while (current) {
    const node: WorkflowNode = nodes.get(current)!, started = performance.now();
    const step: WorkflowTrace = { id: node.id, type: node.type, status: "done", count: 0, durationMs: 0, detail: "Đã chạy." };
    let next: string | undefined = node.next;
    try {
      if (node.type === "retrieve") {
        evidence = await adapters.retrieve(flow.scope, input.query, retrievalConfig.parse(node.config));
        step.count = evidence.count; step.detail = `Tìm thấy ${evidence.count} kết quả trong phạm vi đã chọn.`;
      } else if (node.type === "condition") {
        const enough = evidence.count >= Number(node.config.minimum); next = enough ? node.next : node.otherwise;
        step.count = evidence.count; step.detail = `${enough ? "Đủ" : "Chưa đủ"} số kết quả (${evidence.count}/${node.config.minimum}).`;
      } else if (node.type === "answer") {
        if (!evidence.count) throw new WorkflowError(409, "Không có kết quả để soạn câu trả lời. Hãy thêm nhánh thông báo khi thiếu kết quả.");
        if (!evidence.context.trim()) throw new WorkflowError(409, "Không có trích đoạn dùng được. Hãy kiểm tra nguồn và giới hạn ký tự.");
        if (input.mode === "simulate") {
          step.status = "simulated"; step.detail = "Khi chạy thật, AI sẽ soạn câu trả lời từ các trích đoạn tìm được.";
          result.answer = "";
        } else {
          if (!adapters.generate) throw new WorkflowError(409, "Chưa có model để tạo câu trả lời.");
          result.answer = await adapters.generate(input.query, evidence.context, String(node.config.instructions));
          if (!result.answer.trim()) throw new WorkflowError(502, "Model chưa trả nội dung.");
          result.answer = result.answer.slice(0, 12000); step.detail = "Đã tạo câu trả lời; chưa xác nhận gửi Telegram.";
        }
      } else if (node.type === "text") { result.answer = String(node.config.text); step.detail = "Đã chọn nội dung thông báo cấu hình."; }
      else if (!["start", "end"].includes(node.type)) { step.status = "simulated"; step.detail = "Mô phỏng tác vụ; không gọi dịch vụ, không ghi dữ liệu."; }
    } catch (error) {
      step.status = "error";
      step.detail = error instanceof WorkflowError ? error.message : node.type === "retrieve"
        ? "Không đọc được nguồn. Hãy kiểm tra kho dữ liệu rồi thử lại."
        : "Bước xử lý thất bại. Các bước sau đã dừng.";
      result.answer = "";
      result.status = "failed"; next = undefined;
    }
    step.durationMs = Math.round(performance.now() - started); result.trace.push(step); current = next;
  }
  for (const node of flow.nodes) if (!result.trace.some(step => step.id === node.id)) result.trace.push({ id: node.id, type: node.type, status: "skipped", count: 0, durationMs: 0, detail: "Không nằm trên nhánh đã chạy hoặc bước trước chưa hoàn tất." });
  return result;
}
