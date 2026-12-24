export type TurnPhase = "admission" | "queue" | "prepare" | "prefetch" | "retrieval" | "assessment"
  | "generation" | "authorization" | "tools" | "validation" | "delivery" | "finalize";

export interface TurnTimingSample {
  chatId: number;
  ok: boolean;
  totalMs: number;
  phaseMs: Partial<Record<TurnPhase, number>>;
}

/** Exclusive wall-time phases. A nested assessment pauses retrieval, rather than counting it twice. */
export class TurnTiming {
  private readonly startedAt: number;
  private changedAt: number;
  private current: TurnPhase = "admission";
  private readonly elapsed: Partial<Record<TurnPhase, number>> = {};
  private finished: Omit<TurnTimingSample, "chatId" | "ok"> | undefined;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.startedAt = this.changedAt = this.now();
  }

  public setPhase(phase: TurnPhase): void {
    if (this.finished) return;
    const time = Math.max(this.changedAt, this.now());
    this.elapsed[this.current] = (this.elapsed[this.current] ?? 0) + time - this.changedAt;
    this.changedAt = time;
    this.current = phase;
  }

  public async measure<T>(phase: TurnPhase, operation: () => Promise<T>): Promise<T> {
    const previous = this.current;
    this.setPhase(phase);
    try { return await operation(); }
    finally { this.setPhase(previous); }
  }

  public measureSync<T>(phase: TurnPhase, operation: () => T): T {
    const previous = this.current;
    this.setPhase(phase);
    try { return operation(); }
    finally { this.setPhase(previous); }
  }

  public finish(): Omit<TurnTimingSample, "chatId" | "ok"> {
    if (!this.finished) {
      this.setPhase(this.current);
      this.finished = { totalMs: this.changedAt - this.startedAt, phaseMs: { ...this.elapsed } };
    }
    return { totalMs: this.finished.totalMs, phaseMs: { ...this.finished.phaseMs } };
  }
}

export function timingPercentiles(values: readonly number[]): { samples: number; p50Ms: number | null; p95Ms: number | null } {
  const sorted = values.filter(value => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  const at = (p: number) => sorted.length ? Math.round(sorted[Math.ceil(p * sorted.length) - 1]!) : null;
  return { samples: sorted.length, p50Ms: at(0.5), p95Ms: at(0.95) };
}
