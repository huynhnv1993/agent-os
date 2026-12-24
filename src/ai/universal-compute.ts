import { z } from "zod";
import {
  analyzeNumberPoolSeries,
  analyzeNumericSeries,
  runWalkForwardBacktest,
  strategyDslSchema,
} from "./strategy-compute.js";
import type { DomainObservationRecord } from "../storage/analytics-engine-db.js";

/**
 * Universal Zero-Eval Safe Compute Engine (v13):
 * Offloads deterministic math, multi-criteria decision scoring, and rule-tree classification
 * from the Base LLM onto the local CPU (<1ms, 100% reproducible, model-independent).
 */

export const decisionCriterionSchema = z.object({
  key: z.string().trim().min(1).max(48),
  label: z.string().trim().min(1).max(80).optional(),
  weight: z.number().finite().positive().max(100),
  direction: z.enum(["maximize", "minimize"]).default("maximize"),
});

export const weightedDecisionMatrixDslSchema = z.object({
  mode: z.literal("weighted_decision_matrix"),
  criteria: z.array(decisionCriterionSchema).min(1).max(20),
  minPassScore: z.number().finite().min(0).max(100).optional(),
});

export const ruleConditionSchema = z.object({
  field: z.string().trim().min(1).max(64),
  op: z.enum(["==", "!=", ">", ">=", "<", "<=", "contains", "in"]),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]),
});

export const ruleBranchSchema = z.object({
  name: z.string().trim().min(1).max(80),
  logic: z.enum(["all", "any"]).default("all"),
  conditions: z.array(ruleConditionSchema).min(1).max(12),
  decision: z.string().trim().min(1).max(200),
  severity: z.enum(["info", "low", "medium", "high", "critical"]).optional(),
  actions: z.array(z.string().trim().min(1).max(160)).max(8).optional(),
});

export const ruleDecisionTreeDslSchema = z.object({
  mode: z.literal("rule_decision_tree"),
  branches: z.array(ruleBranchSchema).min(1).max(25),
  defaultDecision: z.string().trim().min(1).max(200).default("Chưa rơi vào nhánh luật cụ thể — cần phân tích bổ sung."),
});

export const formulaStepSchema = z.object({
  output: z.string().trim().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,31}$/),
  expr: z.string().trim().min(1).max(240),
  unit: z.string().trim().max(24).optional(),
  description: z.string().trim().max(120).optional(),
});

export const algorithmTestCaseSchema = z.object({
  name: z.string().trim().min(1).max(80),
  input: z.record(z.string(), z.number().finite()),
  expected: z.number().finite(),
  tolerance: z.number().min(0).max(1000).default(1e-4),
});

export const formulaPipelineDslSchema = z.object({
  mode: z.literal("formula_pipeline"),
  steps: z.array(formulaStepSchema).min(1).max(12),
  primaryOutput: z.string().trim().max(32).optional(),
  testCases: z.array(algorithmTestCaseSchema).max(10).optional(),
});

export const universalAlgorithmSchema = z.union([
  weightedDecisionMatrixDslSchema,
  ruleDecisionTreeDslSchema,
  formulaPipelineDslSchema,
  strategyDslSchema,
]);

export type UniversalAlgorithmDsl = z.infer<typeof universalAlgorithmSchema>;
export type WeightedDecisionMatrixDsl = z.infer<typeof weightedDecisionMatrixDslSchema>;
export type RuleDecisionTreeDsl = z.infer<typeof ruleDecisionTreeDslSchema>;
export type FormulaPipelineDsl = z.infer<typeof formulaPipelineDslSchema>;
export type AlgorithmTestCase = z.infer<typeof algorithmTestCaseSchema>;

export interface FormulaPipelineResult {
  mode: "formula_pipeline";
  outputs: Record<string, number>;
  primaryOutput: string;
  primaryValue: number;
  trace: string[];
  summary: string;
}

export interface AlgorithmTestSuiteResult {
  total: number;
  passed: number;
  failed: number;
  details: Array<{ name: string; passed: boolean; expected: number; actual?: number | undefined; error?: string | undefined }>;
}

export interface DecisionOptionInput {
  name: string;
  scores: Record<string, number>;
}

export interface RankedDecisionOption {
  rank: number;
  name: string;
  totalScore: number; // 0..100
  passed: boolean;
  breakdown: Record<string, number>;
}

export interface WeightedMatrixResult {
  mode: "weighted_decision_matrix";
  ranked: RankedDecisionOption[];
  winner: RankedDecisionOption | null;
  sensitivityMargin: number; // score gap between #1 and #2
  dominantCriterion: string;
  summary: string;
}

export interface RuleTreeResult {
  mode: "rule_decision_tree";
  matchedBranches: Array<{
    name: string;
    decision: string;
    severity?: string | undefined;
    actions: string[];
    trace: string[];
  }>;
  primaryDecision: string;
  usedDefault: boolean;
  summary: string;
}

/**
 * Deterministic Multi-Criteria Weighted Decision Matrix (Min-Max Normalized + Sensitivity Margin).
 */
export function runWeightedDecisionMatrix(
  rawDsl: WeightedDecisionMatrixDsl,
  options: readonly DecisionOptionInput[],
): WeightedMatrixResult {
  const dsl = weightedDecisionMatrixDslSchema.parse(rawDsl);
  if (options.length === 0) {
    return {
      mode: "weighted_decision_matrix",
      ranked: [],
      winner: null,
      sensitivityMargin: 0,
      dominantCriterion: dsl.criteria[0]?.key ?? "",
      summary: "Chưa có phương án (options) nào để chấm điểm.",
    };
  }

  const totalWeight = dsl.criteria.reduce((acc, c) => acc + c.weight, 0);
  const normWeights = new Map<string, number>(
    dsl.criteria.map((c) => [c.key, totalWeight > 0 ? c.weight / totalWeight : 1 / dsl.criteria.length]),
  );

  // Compute min/max per criterion across options for fair scale normalization
  const ranges = new Map<string, { min: number; max: number }>();
  for (const c of dsl.criteria) {
    const vals = options
      .map((o) => Number(o.scores[c.key]))
      .filter((v) => Number.isFinite(v));
    const min = vals.length > 0 ? Math.min(...vals) : 0;
    const max = vals.length > 0 ? Math.max(...vals) : 1;
    ranges.set(c.key, { min, max });
  }

  const scored = options.map((opt) => {
    let total = 0;
    const breakdown: Record<string, number> = {};
    for (const c of dsl.criteria) {
      const rawVal = Number(opt.scores[c.key]);
      const range = ranges.get(c.key)!;
      const w = normWeights.get(c.key)!;
      let norm = 0.5;
      if (Number.isFinite(rawVal)) {
        if (Math.abs(range.max - range.min) < 1e-9) {
          norm = 1.0;
        } else {
          const ratio = (rawVal - range.min) / (range.max - range.min);
          norm = c.direction === "minimize" ? 1 - ratio : ratio;
        }
      }
      const contrib = Number((norm * w * 100).toFixed(2));
      breakdown[c.key] = contrib;
      total += contrib;
    }
    const finalScore = Number(total.toFixed(2));
    return {
      name: opt.name.trim(),
      totalScore: finalScore,
      passed: dsl.minPassScore !== undefined ? finalScore >= dsl.minPassScore : true,
      breakdown,
    };
  });

  scored.sort((a, b) => b.totalScore - a.totalScore || a.name.localeCompare(b.name));
  const ranked: RankedDecisionOption[] = scored.map((item, idx) => ({
    rank: idx + 1,
    ...item,
  }));

  const winner = ranked[0] ?? null;
  const runnerUp = ranked[1] ?? null;
  const sensitivityMargin =
    winner && runnerUp ? Number((winner.totalScore - runnerUp.totalScore).toFixed(2)) : winner ? 100 : 0;

  const sortedCriteria = [...dsl.criteria].sort((a, b) => b.weight - a.weight);
  const dominantCriterion = sortedCriteria[0]?.label ?? sortedCriteria[0]?.key ?? "";

  const lines = [
    `[MA TRẬN QUYẾT ĐỊNH ĐA TIÊU CHÍ — ${ranked.length} phương án, ${dsl.criteria.length} tiêu chí]`,
    ...ranked.map(
      (r) =>
        `#${r.rank} ${r.name}: ${r.totalScore}/100${r.passed ? "" : " (CHƯA ĐẠT NGƯỠNG)"} | Chi tiết: ${Object.entries(r.breakdown)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ")}`,
    ),
    winner && runnerUp
      ? `↳ Chênh lệch #1 vs #2: +${sensitivityMargin} điểm (tiêu chí chi phối nhất: ${dominantCriterion}${sensitivityMargin < 5 ? " — CẢNH BÁO: khoảng cách sát nút, nhạy với thay đổi trọng số!" : ""}).`
      : "",
  ].filter(Boolean);

  return {
    mode: "weighted_decision_matrix",
    ranked,
    winner,
    sensitivityMargin,
    dominantCriterion,
    summary: lines.join("\n"),
  };
}

function evaluateCondition(
  cond: z.infer<typeof ruleConditionSchema>,
  facts: Record<string, unknown>,
): { passed: boolean; trace: string } {
  const actual = facts[cond.field];
  if (actual === undefined || actual === null) {
    return { passed: false, trace: `${cond.field}=(trống) ${cond.op} ${JSON.stringify(cond.value)} -> FALSE` };
  }

  let passed = false;
  switch (cond.op) {
    case "==":
      passed = String(actual).toLowerCase() === String(cond.value).toLowerCase() || actual === cond.value;
      break;
    case "!=":
      passed = String(actual).toLowerCase() !== String(cond.value).toLowerCase() && actual !== cond.value;
      break;
    case ">":
      passed = Number(actual) > Number(cond.value);
      break;
    case ">=":
      passed = Number(actual) >= Number(cond.value);
      break;
    case "<":
      passed = Number(actual) < Number(cond.value);
      break;
    case "<=":
      passed = Number(actual) <= Number(cond.value);
      break;
    case "contains":
      passed = String(actual).toLowerCase().includes(String(cond.value).toLowerCase());
      break;
    case "in":
      passed = Array.isArray(cond.value)
        ? cond.value.some((v) => String(v).toLowerCase() === String(actual).toLowerCase())
        : false;
      break;
  }

  return {
    passed,
    trace: `${cond.field}=${JSON.stringify(actual)} ${cond.op} ${JSON.stringify(cond.value)} -> ${passed ? "TRUE" : "FALSE"}`,
  };
}

/**
 * Deterministic JSON AST Rule Decision Tree Evaluator (Zero eval(), full decision trace).
 */
export function runRuleDecisionTree(
  rawDsl: RuleDecisionTreeDsl,
  facts: Record<string, unknown>,
): RuleTreeResult {
  const dsl = ruleDecisionTreeDslSchema.parse(rawDsl);
  const matchedBranches: RuleTreeResult["matchedBranches"] = [];

  for (const branch of dsl.branches) {
    const evals = branch.conditions.map((c) => evaluateCondition(c, facts));
    const ok =
      branch.logic === "all"
        ? evals.every((e) => e.passed)
        : evals.some((e) => e.passed);
    if (ok) {
      matchedBranches.push({
        name: branch.name,
        decision: branch.decision,
        severity: branch.severity,
        actions: branch.actions ?? [],
        trace: evals.map((e) => e.trace),
      });
    }
  }

  const usedDefault = matchedBranches.length === 0;
  const primaryDecision = matchedBranches[0]?.decision ?? dsl.defaultDecision;

  const summaryLines = [
    `[CÂY LUẬT QUYẾT ĐỊNH TẤT ĐỊNH — khớp ${matchedBranches.length}/${dsl.branches.length} nhánh]`,
    ...(usedDefault
      ? [`↳ Kết luận mặc định: ${dsl.defaultDecision}`]
      : matchedBranches.map(
          (b) =>
            `• Nhánh "${b.name}"${b.severity ? ` [${b.severity.toUpperCase()}]` : ""}: ${b.decision}${b.actions.length > 0 ? ` | Hành động: ${b.actions.join("; ")}` : ""}\n  Trace: ${b.trace.join(" AND ")}`,
        )),
  ];

  return {
    mode: "rule_decision_tree",
    matchedBranches,
    primaryDecision,
    usedDefault,
    summary: summaryLines.join("\n"),
  };
}

// =========================================================================
// v15 Zero-Eval Safe Formula AST Evaluator (Recursive Descent, Depth <= 8)
// =========================================================================

type FormulaToken =
  | { kind: "num"; value: number }
  | { kind: "id"; value: string }
  | { kind: "op"; value: string }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "comma" };

function tokenizeFormula(expr: string): FormulaToken[] {
  if (expr.length > 240) {
    throw new Error("Biểu thức vượt quá giới hạn 240 ký tự.");
  }
  const tokens: FormulaToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let end = i;
      let dots = 0;
      while (end < expr.length && /[0-9.]/.test(expr[end]!)) {
        if (expr[end] === ".") dots += 1;
        end += 1;
      }
      if (dots > 1) throw new Error(`Số không hợp lệ trong biểu thức: ${expr.slice(i, end)}`);
      const n = Number(expr.slice(i, end));
      if (!Number.isFinite(n)) throw new Error(`Số không hữu hạn: ${expr.slice(i, end)}`);
      tokens.push({ kind: "num", value: n });
      i = end;
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let end = i;
      while (end < expr.length && /[a-zA-Z0-9_]/.test(expr[end]!)) end += 1;
      tokens.push({ kind: "id", value: expr.slice(i, end) });
      i = end;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (two === ">=" || two === "<=" || two === "==" || two === "!=") {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if ("+-*/%^<>".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma" });
      i += 1;
      continue;
    }
    throw new Error(`Ký tự không được phép trong biểu thức an toàn: "${ch}"`);
  }
  return tokens;
}

const ALLOWED_FORMULA_FNS = new Set([
  "min",
  "max",
  "avg",
  "abs",
  "round",
  "floor",
  "ceil",
  "clamp",
  "sqrt",
  "log",
  "if",
]);

/**
 * Evaluates a mathematical formula strictly via a bounded recursive-descent parser (ZERO eval(),
 * max depth = 8, max operations = 24, finite-number output guarantee).
 */
export function evaluateSafeFormula(
  expr: string,
  variables: Readonly<Record<string, number>>,
): number {
  const tokens = tokenizeFormula(expr);
  if (tokens.length === 0) {
    throw new Error("Biểu thức rỗng.");
  }
  let pos = 0;
  let ops = 0;
  const MAX_OPS = 24;
  const MAX_DEPTH = 8;

  const bumpOp = (): void => {
    ops += 1;
    if (ops > MAX_OPS) {
      throw new Error(`Biểu thức vượt quá giới hạn an toàn (${MAX_OPS} phép tính).`);
    }
  };

  const peek = (): FormulaToken | undefined => tokens[pos];
  const consume = (): FormulaToken | undefined => {
    const t = tokens[pos];
    pos += 1;
    return t;
  };

  const parseComparison = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Error("Độ sâu ngoặc biểu thức vượt quá giới hạn an toàn (8).");
    let left = parseAdditive(depth);
    while (
      peek()?.kind === "op" &&
      [">", ">=", "<", "<=", "==", "!="].includes((peek() as { kind: "op"; value: string }).value)
    ) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parseAdditive(depth);
      bumpOp();
      if (op === ">") left = left > right ? 1 : 0;
      else if (op === ">=") left = left >= right ? 1 : 0;
      else if (op === "<") left = left < right ? 1 : 0;
      else if (op === "<=") left = left <= right ? 1 : 0;
      else if (op === "==") left = Math.abs(left - right) < 1e-9 ? 1 : 0;
      else if (op === "!=") left = Math.abs(left - right) >= 1e-9 ? 1 : 0;
    }
    return left;
  };

  const parseAdditive = (depth: number): number => {
    let left = parseMultiplicative(depth);
    while (
      peek()?.kind === "op" &&
      ((peek() as { kind: "op"; value: string }).value === "+" ||
        (peek() as { kind: "op"; value: string }).value === "-")
    ) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parseMultiplicative(depth);
      bumpOp();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  };

  const parseMultiplicative = (depth: number): number => {
    let left = parsePower(depth);
    while (
      peek()?.kind === "op" &&
      ["*", "/", "%"].includes((peek() as { kind: "op"; value: string }).value)
    ) {
      const op = (consume() as { kind: "op"; value: string }).value;
      const right = parsePower(depth);
      bumpOp();
      if (op === "*") left *= right;
      else if (op === "/") {
        if (Math.abs(right) < 1e-12) throw new Error("Chia cho 0 trong biểu thức.");
        left /= right;
      } else {
        if (Math.abs(right) < 1e-12) throw new Error("Chia lấy dư cho 0 trong biểu thức.");
        left %= right;
      }
    }
    return left;
  };

  const parsePower = (depth: number): number => {
    const base = parseUnary(depth);
    if (peek()?.kind === "op" && (peek() as { kind: "op"; value: string }).value === "^") {
      consume();
      const exp = parsePower(depth + 1);
      bumpOp();
      const res = Math.pow(base, exp);
      if (!Number.isFinite(res)) throw new Error("Lũy thừa tràn số hoặc không xác định.");
      return res;
    }
    return base;
  };

  const parseUnary = (depth: number): number => {
    if (peek()?.kind === "op") {
      const val = (peek() as { kind: "op"; value: string }).value;
      if (val === "-") {
        consume();
        bumpOp();
        return -parseUnary(depth + 1);
      }
      if (val === "+") {
        consume();
        return parseUnary(depth + 1);
      }
    }
    return parsePrimary(depth);
  };

  const parsePrimary = (depth: number): number => {
    if (depth > MAX_DEPTH) throw new Error("Độ sâu AST vượt quá giới hạn an toàn (8).");
    const t = consume();
    if (!t) throw new Error("Biểu thức kết thúc đột ngột.");

    if (t.kind === "num") return t.value;

    if (t.kind === "lparen") {
      const v = parseComparison(depth + 1);
      if (consume()?.kind !== "rparen") throw new Error("Thiếu dấu ngoặc đóng ')'.");
      return v;
    }

    if (t.kind === "id") {
      // Function call?
      if (peek()?.kind === "lparen") {
        const fn = t.value.toLowerCase();
        if (!ALLOWED_FORMULA_FNS.has(fn)) {
          throw new Error(`Hàm "${t.value}" không nằm trong danh sách hàm toán an toàn.`);
        }
        consume(); // '('
        const args: number[] = [];
        if (peek()?.kind !== "rparen") {
          args.push(parseComparison(depth + 1));
          while (peek()?.kind === "comma") {
            consume();
            args.push(parseComparison(depth + 1));
          }
        }
        if (consume()?.kind !== "rparen") throw new Error(`Thiếu ')' khi gọi hàm ${fn}.`);
        bumpOp();

        if (fn === "min") {
          if (args.length === 0) throw new Error("min() cần ít nhất 1 tham số.");
          return Math.min(...args);
        }
        if (fn === "max") {
          if (args.length === 0) throw new Error("max() cần ít nhất 1 tham số.");
          return Math.max(...args);
        }
        if (fn === "avg") {
          if (args.length === 0) throw new Error("avg() cần ít nhất 1 tham số.");
          return args.reduce((a, b) => a + b, 0) / args.length;
        }
        if (fn === "abs") return Math.abs(args[0] ?? 0);
        if (fn === "floor") return Math.floor(args[0] ?? 0);
        if (fn === "ceil") return Math.ceil(args[0] ?? 0);
        if (fn === "round") {
          const val = args[0] ?? 0;
          const dec = Math.max(0, Math.min(8, Math.round(args[1] ?? 0)));
          const f = Math.pow(10, dec);
          return Math.round(val * f) / f;
        }
        if (fn === "clamp") {
          if (args.length < 3) throw new Error("clamp(x, lo, hi) cần 3 tham số.");
          return Math.max(args[1]!, Math.min(args[2]!, args[0]!));
        }
        if (fn === "sqrt") {
          const val = args[0] ?? 0;
          if (val < 0) throw new Error("sqrt() không nhận số âm.");
          return Math.sqrt(val);
        }
        if (fn === "log") {
          const val = args[0] ?? 0;
          if (val <= 0) throw new Error("log() yêu cầu số dương.");
          return Math.log(val);
        }
        if (fn === "if") {
          if (args.length < 3) throw new Error("if(cond, thenVal, elseVal) cần 3 tham số.");
          return args[0]! !== 0 ? args[1]! : args[2]!;
        }
      }

      if (!Object.prototype.hasOwnProperty.call(variables, t.value)) {
        throw new Error(`Thiếu biến đầu vào "${t.value}".`);
      }
      const val = Number(variables[t.value]);
      if (!Number.isFinite(val)) throw new Error(`Biến "${t.value}" không phải số hợp lệ.`);
      return val;
    }

    throw new Error(`Token không hợp lệ trong biểu thức: ${JSON.stringify(t)}`);
  };

  const result = parseComparison(0);
  if (pos < tokens.length) {
    throw new Error("Còn dư token không hợp lệ ở cuối biểu thức.");
  }
  if (!Number.isFinite(result)) {
    throw new Error("Kết quả tính toán không hữu hạn.");
  }
  return Number(result.toFixed(6));
}

/**
 * Executes a multi-step chained `formula_pipeline` DSL on CPU (<1ms, zero eval()).
 */
export function runFormulaPipeline(
  rawDsl: FormulaPipelineDsl,
  inputVars: Record<string, number>,
): FormulaPipelineResult {
  const dsl = formulaPipelineDslSchema.parse(rawDsl);
  const scope: Record<string, number> = { ...inputVars };
  const outputs: Record<string, number> = {};
  const trace: string[] = [];

  for (const step of dsl.steps) {
    const val = evaluateSafeFormula(step.expr, scope);
    scope[step.output] = val;
    outputs[step.output] = val;
    trace.push(
      `• ${step.output} = ${step.expr} => ${val}${step.unit ? ` ${step.unit}` : ""}${step.description ? ` (${step.description})` : ""}`,
    );
  }

  const primaryOutput =
    dsl.primaryOutput && outputs[dsl.primaryOutput] !== undefined
      ? dsl.primaryOutput
      : dsl.steps[dsl.steps.length - 1]!.output;
  const primaryValue = outputs[primaryOutput]!;

  const summary = [
    `[CÔNG THỨC TÍNH TOÁN AN TOÀN (FORMULA AST — ${dsl.steps.length} bước, 0% eval)]`,
    ...trace,
    `↳ Kết quả chính (${primaryOutput}): ${primaryValue}`,
  ].join("\n");

  return {
    mode: "formula_pipeline",
    outputs,
    primaryOutput,
    primaryValue,
    trace,
    summary,
  };
}

/**
 * Built-in Regression Test Runner for Executable Cognitive Asset Algorithms:
 * Verifies every attached `testCases` before allowing an algorithm DSL upgrade (`v1 -> v2`).
 */
export function runAlgorithmTestCases(rawDsl: Record<string, unknown>): AlgorithmTestSuiteResult {
  const parsed = universalAlgorithmSchema.safeParse(rawDsl);
  if (!parsed.success) {
    return {
      total: 1,
      passed: 0,
      failed: 1,
      details: [{ name: "schema_validation", passed: false, expected: 1, error: parsed.error.issues[0]?.message ?? "Invalid DSL" }],
    };
  }
  if (parsed.data.mode !== "formula_pipeline" || !parsed.data.testCases || parsed.data.testCases.length === 0) {
    return { total: 0, passed: 0, failed: 0, details: [] };
  }

  const details: AlgorithmTestSuiteResult["details"] = [];
  let passed = 0;
  for (const tc of parsed.data.testCases) {
    try {
      const res = runFormulaPipeline(parsed.data, tc.input);
      const ok = Math.abs(res.primaryValue - tc.expected) <= tc.tolerance;
      if (ok) passed += 1;
      details.push({
        name: tc.name,
        passed: ok,
        expected: tc.expected,
        actual: res.primaryValue,
        ...(!ok ? { error: `Lệch ${Math.abs(res.primaryValue - tc.expected).toFixed(4)} > tolerance ${tc.tolerance}` } : {}),
      });
    } catch (err) {
      details.push({
        name: tc.name,
        passed: false,
        expected: tc.expected,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return {
    total: details.length,
    passed,
    failed: details.length - passed,
    details,
  };
}

/**
 * Unified CPU Dispatcher for any stored `executableDsl` inside a Cognitive Asset.
 */
export function executeUniversalAlgorithm(
  rawDsl: Record<string, unknown>,
  runtimeInput: {
    options?: DecisionOptionInput[] | undefined;
    facts?: Record<string, unknown> | undefined;
    observations?: readonly DomainObservationRecord[] | undefined;
  },
): { mode: string; summary: string; data: unknown } {
  const parsed = universalAlgorithmSchema.parse(rawDsl);
  if (parsed.mode === "weighted_decision_matrix") {
    const res = runWeightedDecisionMatrix(parsed, runtimeInput.options ?? []);
    return { mode: res.mode, summary: res.summary, data: res };
  }
  if (parsed.mode === "rule_decision_tree") {
    const res = runRuleDecisionTree(parsed, runtimeInput.facts ?? {});
    return { mode: res.mode, summary: res.summary, data: res };
  }
  if (parsed.mode === "formula_pipeline") {
    const numVars: Record<string, number> = {};
    for (const [k, v] of Object.entries(runtimeInput.facts ?? {})) {
      const n = Number(v);
      if (Number.isFinite(n)) numVars[k] = n;
    }
    const res = runFormulaPipeline(parsed, numVars);
    return { mode: res.mode, summary: res.summary, data: res };
  }
  const obs = runtimeInput.observations ?? [];
  if (parsed.mode === "number_pool") {
    const calc = analyzeNumberPoolSeries(obs, parsed);
    const bt = runWalkForwardBacktest(obs, parsed);
    return {
      mode: "number_pool",
      summary: `Top picks: ${calc.topPicks.map((p) => `${p.num}(score=${p.score})`).join(", ")} | ${bt.summary}`,
      data: { calc, backtest: bt },
    };
  }
  const calc = analyzeNumericSeries(obs, parsed);
  const bt = runWalkForwardBacktest(obs, parsed);
  return {
    mode: "numeric_series",
    summary: calc
      ? `Latest=${calc.latestValue}, SMA=${calc.smaShort}/${calc.smaLong}, Signal=${calc.signal} | ${bt.summary}`
      : bt.summary,
    data: { calc, backtest: bt },
  };
}
