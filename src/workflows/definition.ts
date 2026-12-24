import { createHash } from "node:crypto";
import { z } from "zod";

export class WorkflowError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}
export const WORKFLOW_CAPABILITY = "group-workflows-v2";
export const workflowKind = z.enum(["data", "answer"]);
export type WorkflowKind = z.infer<typeof workflowKind>;
export const actionTypes = ["pull_all", "index_rag", "analyze_members", "extract_domains"] as const;
const nodeTypes = ["start", ...actionTypes, "retrieve", "condition", "answer", "text", "end"] as const;
export type NodeType = typeof nodeTypes[number];
const idSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/);
const scopeSchema = z.string().regex(/^(bot|[1-9]\d{0,19}):(-[1-9]\d{0,15})$/)
  .refine(value => Number.isSafeInteger(Number(value.split(":")[1])));
const nodeSchema = z.object({ id: idSchema, type: z.enum(nodeTypes), config: z.record(z.string(), z.unknown()),
  next: idSchema.optional(), otherwise: idSchema.optional() }).strict();
const definitionSchema = z.object({ schemaVersion: z.literal(1), name: z.string().trim().min(1).max(100),
  kind: workflowKind, scope: scopeSchema, entry: idSchema, nodes: z.array(nodeSchema).min(2).max(24) }).strict();
export type WorkflowDefinition = z.infer<typeof definitionSchema>;
export type WorkflowNode = WorkflowDefinition["nodes"][number];
const empty = z.object({}).strict();
export const retrievalConfig = z.object({ sources: z.array(z.enum(["bot", "archive"])).min(1).max(2)
  .refine(sources => new Set(sources).size === sources.length), limit: z.number().int().min(1).max(10),
  maxChars: z.number().int().min(500).max(4000) }).strict();
export type RetrievalConfig = z.infer<typeof retrievalConfig>;
const schemas: Record<NodeType, z.ZodType> = { start: empty, end: empty, pull_all: empty, index_rag: empty,
  analyze_members: empty, extract_domains: empty, retrieve: retrievalConfig,
  condition: z.object({ minimum: z.number().int().min(1).max(10) }).strict(),
  answer: z.object({ instructions: z.string().trim().min(1).max(2000) }).strict(),
  text: z.object({ text: z.string().trim().min(1).max(2000) }).strict() };
export const workflowCatalog = nodeTypes.map(type => ({ type,
  label: ({ start: "Bắt đầu", pull_all: "Đồng bộ tin và media", index_rag: "Lập chỉ mục tìm kiếm",
    analyze_members: "Phân tích thành viên", extract_domains: "Chắt lọc tri thức", retrieve: "Tìm nguồn",
    condition: "Đủ số kết quả?", answer: "Soạn câu trả lời", text: "Thông báo cố định", end: "Kết thúc" })[type],
  kinds: (["start", "end"].includes(type) ? ["data", "answer"] : actionTypes.includes(type as typeof actionTypes[number]) ? ["data"] : ["answer"]) as WorkflowKind[],
  effect: actionTypes.includes(type as typeof actionTypes[number]) ? "write" : type === "answer" ? "model" : "read",
  defaults: type === "retrieve" ? { sources: ["bot", "archive"], limit: 10, maxChars: 4000 }
    : type === "condition" ? { minimum: 1 } : type === "answer" ? { instructions: "Trả lời ngắn gọn bằng tiếng Việt, trích dẫn nguồn và nói rõ phần chưa đủ bằng chứng." }
    : type === "text" ? { text: "Chưa đủ bằng chứng trong dữ liệu của nhóm để trả lời câu hỏi này." } : {},
}));

export function parseScope(scope: string) {
  if (!scopeSchema.safeParse(scope).success) throw new WorkflowError(400, "Phạm vi quy trình không hợp lệ.");
  const [account, rawId] = scope.split(":"); return { account: account!, chatId: Number(rawId) };
}
export function parseWorkflow(value: unknown): WorkflowDefinition {
  const parsed = definitionSchema.safeParse(value);
  if (!parsed.success) throw new WorkflowError(400, "Định nghĩa không hợp lệ: kiểm tra tên, phạm vi và tối đa 24 bước.");
  for (const node of parsed.data.nodes) {
    const config = schemas[node.type].safeParse(node.config);
    if (!config.success) throw new WorkflowError(400, `Cấu hình bước ${node.id} không hợp lệ.`);
    node.config = config.data as Record<string, unknown>;
  }
  return parsed.data;
}
export function workflowDigest(definition: WorkflowDefinition) {
  return createHash("sha256").update(JSON.stringify(parseWorkflow(definition))).digest("hex");
}
/** Stored history stays readable when new setup checks are introduced. */
export function validateWorkflow(value: unknown, purpose: "execute" | "read" = "execute"): string[] {
  let flow: WorkflowDefinition;
  try { flow = parseWorkflow(value); } catch (error) { return [error instanceof WorkflowError ? error.message : "Định nghĩa không hợp lệ."]; }
  const errors: string[] = [], nodes = new Map(flow.nodes.map(n => [n.id, n]));
  if (nodes.size !== flow.nodes.length) errors.push("ID bước bị trùng.");
  if (nodes.get(flow.entry)?.type !== "start" || flow.nodes.filter(n => n.type === "start").length !== 1) errors.push("Cần đúng một bước bắt đầu tại điểm vào.");
  if (flow.nodes.filter(n => n.type === "answer").length > 1) errors.push("Mỗi quy trình chỉ có một bước gọi model.");
  if (purpose === "execute" && flow.kind === "data" && !flow.nodes.some(n => actionTypes.includes(n.type as typeof actionTypes[number]))) {
    errors.push("Hãy thêm ít nhất một tác vụ trước khi chạy thử.");
  }
  for (const node of flow.nodes) {
    if (!workflowCatalog.find(c => c.type === node.type)!.kinds.includes(flow.kind)) errors.push(`Bước ${node.id} không thuộc loại quy trình này.`);
    if (purpose === "execute" && flow.scope.startsWith("bot:")) {
      if (node.type === "pull_all" || node.type === "extract_domains") {
        errors.push("Chọn kho tài khoản để đồng bộ hoặc chắt lọc lịch sử.");
      }
      if (node.type === "retrieve" && !(node.config.sources as string[]).includes("bot")) {
        errors.push("Nguồn hiện tại chỉ có kho bot. Chọn kho bot hoặc chuyển sang một tài khoản có lịch sử.");
      }
    }
    if (node.type !== "end" && !node.next) errors.push(`Bước ${node.id} chưa có bước tiếp theo.`);
    if (node.type === "condition" && !node.otherwise) errors.push(`Bước ${node.id} thiếu nhánh không đủ kết quả.`);
    if (node.type !== "condition" && node.otherwise) errors.push(`Bước ${node.id} không hỗ trợ nhánh điều kiện.`);
    if (node.type === "end" && (node.next || node.otherwise)) errors.push(`Bước kết thúc ${node.id} không có đầu ra.`);
    for (const target of [node.next, node.otherwise].filter(Boolean)) if (!nodes.has(target!)) errors.push(`Bước ${node.id} nối tới bước không tồn tại: ${target}.`);
  }
  const visiting = new Set<string>(), visited = new Set<string>();
  function walk(id: string) {
    if (visiting.has(id)) { errors.push(`Có chu trình tại bước ${id}.`); return; }
    if (visited.has(id) || !nodes.has(id)) return;
    visiting.add(id); const node = nodes.get(id)!;
    for (const next of [node.next, node.otherwise]) if (next) walk(next);
    visiting.delete(id); visited.add(id);
  }
  walk(flow.entry);
  for (const node of flow.nodes) if (!visited.has(node.id)) errors.push(`Bước ${node.id} không thể tới từ điểm bắt đầu.`);
  if (!errors.length && flow.kind === "answer") {
    const checked = new Set<string>();
    const limits = new Map<string, number>();
    function checkPath(id: string, limit: number, reply: boolean) {
      const key = `${id}:${limit}:${reply}`; if (checked.has(key)) return; checked.add(key);
      const node = nodes.get(id)!;
      if (["condition", "answer"].includes(node.type) && !limit) errors.push(`Bước ${id} cần bước tìm nguồn ở trước trên mọi đường đi.`);
      if (node.type === "condition") limits.set(id, Math.max(limits.get(id) ?? 0, limit));
      if (node.type === "end" && !reply) errors.push(`Đường tới ${id} chưa tạo kết quả trả lời.`);
      for (const next of [node.next, node.otherwise]) if (next) {
        checkPath(next, node.type === "retrieve" ? Number(node.config.limit) : limit, reply || ["answer", "text"].includes(node.type));
      }
    }
    checkPath(flow.entry, 0, false);
    if (purpose === "execute") for (const [id, limit] of limits) {
      const minimum = Number(nodes.get(id)!.config.minimum);
      if (limit && minimum > limit) errors.push(`Bước ${id} cần ${minimum} kết quả nhưng chỉ có thể tìm tối đa ${limit}. Hãy giảm ngưỡng hoặc tăng giới hạn tìm kiếm.`);
    }
  }
  return [...new Set(errors)];
}
export function defaultWorkflow(scope: string, kind: WorkflowKind): WorkflowDefinition {
  const { account } = parseScope(scope);
  const node = (id: string, type: NodeType, next?: string): WorkflowNode => ({ id, type,
    config: structuredClone(workflowCatalog.find(c => c.type === type)!.defaults), ...(next ? { next } : {}) });
  const retrieve = node("retrieve", "retrieve", "enough");
  if (account === "bot") retrieve.config.sources = ["bot"];
  const dataSteps = account === "bot" ? [node("start", "start", "index")] : [node("start", "start", "pull"), node("pull", "pull_all", "index")];
  return { schemaVersion: 1, name: kind === "data" ? "Xử lý dữ liệu nhóm" : "Trả lời từ dữ liệu nhóm", kind, scope, entry: "start",
    nodes: kind === "data" ? [...dataSteps, node("index", "index_rag", "end"), node("end", "end")]
      : [node("start", "start", "retrieve"), retrieve, { ...node("enough", "condition", "answer"), otherwise: "fallback" },
        node("answer", "answer", "end"), node("fallback", "text", "end"), node("end", "end")] };
}
