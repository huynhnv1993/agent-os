import { spawn } from "node:child_process";

export interface SandboxTestCase {
  name: string;
  input: Record<string, unknown>;
  expected: unknown;
  tolerance?: number | undefined;
}

export interface SandboxBundle {
  /** Pure JS function body or arrow/function expression assigned to `run(input)`. */
  code: string;
  testCases?: SandboxTestCase[] | undefined;
}

export interface SandboxRunResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  durationMs: number;
  timedOut?: boolean;
}

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_CODE_BYTES = 24_000;
const MAX_OUTPUT_BYTES = 64_000;

/**
 * Isolated pure-JS runner:
 * - Separate child process with `env: {}` (no secrets, no tokens)
 * - Node `--permission` (no fs read/write, no child_process, no worker threads)
 * - `--max-old-space-size=64` memory cap
 * - Hard timeout kill (default 3000ms)
 * - JSON-in / JSON-out only; never runs in the main bot event loop.
 */
const HARNESS_SOURCE = `
let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { raw += chunk; });
process.stdin.on("end", async () => {
  try {
    const req = JSON.parse(raw || "{}");
    const code = String(req.code ?? "");
    const input = req.input ?? {};
    const banned = /\\b(require|import|process|globalThis|fetch|XMLHttpRequest|WebSocket|Buffer|Function|eval)\\b/;
    if (banned.test(code)) {
      process.stdout.write(JSON.stringify({ ok: false, error: "Sandbox chặn từ khóa truy cập hệ thống/mạng." }));
      return;
    }
    const factory = new Function(
      "input",
      "\\"use strict\\";\\n" + code + "\\n; if (typeof run === \\"function\\") return run(input);"
    );
    const out = await factory(input);
    process.stdout.write(JSON.stringify({ ok: true, output: out }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: err && err.message ? String(err.message) : String(err) }));
  }
});
`;

export function runInSandbox(
  code: string,
  input: Record<string, unknown>,
  options: { timeoutMs?: number } = {},
): Promise<SandboxRunResult> {
  const started = Date.now();
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 200), 10_000);
  if (!code.trim()) {
    return Promise.resolve({ ok: false, error: "Mã sandbox trống.", durationMs: 0 });
  }
  if (Buffer.byteLength(code, "utf8") > MAX_CODE_BYTES) {
    return Promise.resolve({ ok: false, error: `Mã vượt giới hạn ${MAX_CODE_BYTES} bytes.`, durationMs: 0 });
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: SandboxRunResult) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    const child = spawn(
      process.execPath,
      ["--max-old-space-size=64", "--permission", "-e", HARNESS_SOURCE],
      {
        env: {},
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        ok: false,
        error: `Quá thời gian thực thi (${timeoutMs}ms).`,
        durationMs: Date.now() - started,
        timedOut: true,
      });
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < MAX_OUTPUT_BYTES) stdout += chunk;
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < 4000) stderr += chunk;
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      finish({ ok: false, error: err.message, durationMs: Date.now() - started });
    });

    child.on("close", (exitCode) => {
      clearTimeout(timer);
      if (settled) return;
      const durationMs = Date.now() - started;
      try {
        const parsed = JSON.parse(stdout) as { ok?: boolean; output?: unknown; error?: string };
        if (parsed.ok) {
          finish({ ok: true, output: parsed.output, durationMs });
        } else {
          finish({ ok: false, error: parsed.error || stderr.trim() || `Exit ${exitCode}`, durationMs });
        }
      } catch {
        finish({
          ok: false,
          error: stderr.trim() || `Sandbox trả dữ liệu không hợp lệ (exit ${exitCode}).`,
          durationMs,
        });
      }
    });

    child.stdin.write(JSON.stringify({ code, input }));
    child.stdin.end();
  });
}

function deepMatch(actual: unknown, expected: unknown, tolerance = 1e-4): boolean {
  if (typeof expected === "number" && typeof actual === "number") {
    return Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance;
  }
  return JSON.stringify(actual) === JSON.stringify(expected);
}

export async function runSandboxTestCases(bundle: SandboxBundle): Promise<{
  total: number;
  passed: number;
  failed: number;
  details: Array<{ name: string; passed: boolean; expected: unknown; actual?: unknown; error?: string }>;
}> {
  const cases = Array.isArray(bundle.testCases) ? bundle.testCases : [];
  if (cases.length === 0) {
    return { total: 0, passed: 0, failed: 0, details: [] };
  }
  let passed = 0;
  const details: Array<{ name: string; passed: boolean; expected: unknown; actual?: unknown; error?: string }> = [];
  for (const tc of cases) {
    const res = await runInSandbox(bundle.code, tc.input ?? {});
    if (!res.ok) {
      details.push({ name: tc.name, passed: false, expected: tc.expected, error: res.error ?? "Lỗi thực thi" });
      continue;
    }
    const ok = deepMatch(res.output, tc.expected, tc.tolerance ?? 1e-4);
    if (ok) passed += 1;
    details.push({
      name: tc.name,
      passed: ok,
      expected: tc.expected,
      actual: res.output,
      ...(!ok ? { error: `Kết quả ${JSON.stringify(res.output)} khác kỳ vọng ${JSON.stringify(tc.expected)}` } : {}),
    });
  }
  return { total: cases.length, passed, failed: cases.length - passed, details };
}
