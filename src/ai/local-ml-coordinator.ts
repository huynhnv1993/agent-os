import { timingPercentiles } from "../security/turn-timing.js";

export interface ManagedMlEngine {
  id: string;
  label: string;
  weightMb: number;
  isReady: () => boolean;
  dispose: () => Promise<void>;
}

export interface MlEngineStatus {
  id: string;
  label: string;
  weightMb: number;
  loaded: boolean;
  activeOps: number;
  lastUsedAt: string | null;
}

export interface MlCoordinatorSnapshot {
  maxLoadedModels: number;
  maxRamMb: number;
  loadedCount: number;
  estimatedRamMb: number;
  reservedCount: number;
  reservedRamMb: number;
  evictions: number;
  engines: MlEngineStatus[];
}

interface InternalEngineEntry {
  engine: ManagedMlEngine;
  activeOps: number;
  lastUsedMs: number;
}

export class MlCapacityError extends Error {
  constructor() { super("Local ML capacity is busy or insufficient; retry after active work finishes"); }
}

/**
 * Local ML Resource Budget Coordinator (ADR-11.1):
 * Coordinates RAM across local CPU ONNX engines (`MiniLM`, `PhoWhisper`, `antelopev2`).
 * Evicts the least-recently-used IDLE engine when loading a new engine would exceed
 * `maxLoadedModels` (default 2) or `maxRamMb` (default 900 MB).
 * Never evicts an engine with `activeOps > 0`.
 */
export class LocalMlCoordinator {
  private readonly maxLoadedModels: number;
  private readonly maxRamMb: number;
  private readonly entries = new Map<string, InternalEngineEntry>();
  private evictions = 0;
  private admission: Promise<void> = Promise.resolve();
  private readonly admissionWaits: number[] = [];
  private pendingAdmissions = 0;

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.admission.then(operation);
    this.admission = result.then(() => undefined, () => undefined);
    return result;
  }

  constructor(options?: { maxLoadedModels?: number | undefined; maxRamMb?: number | undefined }) {
    this.maxLoadedModels = Math.max(1, options?.maxLoadedModels ?? 2);
    this.maxRamMb = Math.max(256, options?.maxRamMb ?? 900);
  }

  public register(engine: ManagedMlEngine): void {
    if (this.entries.has(engine.id)) throw new Error(`ML engine already registered: ${engine.id}`);
    if (!Number.isFinite(engine.weightMb) || engine.weightMb <= 0) throw new Error("Invalid ML engine weight");
    this.entries.set(engine.id, {
      engine,
      activeOps: 0,
      lastUsedMs: 0,
    });
  }

  public async acquire(id: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const queuedAt = performance.now();
    this.pendingAdmissions++;
    let entered = false;
    try { await this.serialize(async () => {
      entered = true;
      this.pendingAdmissions--;
      this.admissionWaits.push(Math.max(0, performance.now() - queuedAt));
      if (this.admissionWaits.length > 100) this.admissionWaits.shift();
      signal?.throwIfAborted();
      const target = this.entries.get(id);
      if (!target) throw new Error(`Unregistered ML engine: ${id}`);
      if (target.engine.weightMb > this.maxRamMb) throw new MlCapacityError();
      await this.reconcile(id);
      signal?.throwIfAborted();
      // Reserve before leaving serialized admission, including cold loads and nested leases.
      target.activeOps += 1;
      target.lastUsedMs = Date.now();
    }); } finally {
      if (!entered) this.pendingAdmissions--;
    }
  }

  public getAdmissionTimingStats() {
    return { pending: this.pendingAdmissions, ...timingPercentiles(this.admissionWaits), window: "process_local_last_100" as const };
  }

  public async release(id: string): Promise<void> {
    await this.serialize(async () => {
      const target = this.entries.get(id);
      if (!target) return;
      target.activeOps = Math.max(0, target.activeOps - 1);
      target.lastUsedMs = Date.now();
      // A failed cold load can own partial native allocations while isReady() is false.
      if (target.activeOps === 0 && !target.engine.isReady()) {
        await target.engine.dispose().catch(() => undefined);
      }
      await this.reconcile();
    });
  }

  public async withLease<T>(id: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(id, signal);
    try {
      signal?.throwIfAborted();
      return await fn();
    } finally {
      await this.release(id);
    }
  }

  private async reconcile(incomingId?: string): Promise<void> {
    // Called under the admission lock. Active cold loads count exactly like resident models.
    while (true) {
      const residents = [...this.entries.values()].filter(e =>
        e.engine.isReady() || e.activeOps > 0 || e.engine.id === incomingId);
      if (residents.length <= this.maxLoadedModels && residents.reduce((sum, e) => sum + e.engine.weightMb, 0) <= this.maxRamMb) return;
      const victim = residents.filter(e => e.engine.id !== incomingId && e.activeOps === 0 && e.engine.isReady())
        .sort((a, b) => a.lastUsedMs - b.lastUsedMs)[0];
      if (!victim || !(await this.disposeIdle(victim))) {
        if (incomingId) throw new MlCapacityError();
        return; // Other active leases remain protected; their releases reconcile again.
      }
    }
  }

  private async disposeIdle(entry: InternalEngineEntry): Promise<boolean> {
    try {
      await entry.engine.dispose();
      if (entry.engine.isReady()) return false;
      this.evictions += 1;
      return true;
    } catch { return false; }
  }

  public async disposeIfIdle(id: string): Promise<boolean> {
    return this.serialize(async () => {
      const entry = this.entries.get(id);
      return Boolean(entry && entry.activeOps === 0 && await this.disposeIdle(entry));
    });
  }

  /**
   * Emergency RAM shedding (v16 Self-Recovery Watchdog):
   * Disposes every loaded engine that currently has `activeOps === 0`.
   * Returns the list of evicted engine IDs.
   */
  public async evictAllIdle(): Promise<string[]> {
    return this.serialize(async () => {
      const evicted: string[] = [];
      for (const entry of this.entries.values()) {
        if (entry.engine.isReady() && entry.activeOps === 0 && await this.disposeIdle(entry)) {
          evicted.push(entry.engine.id);
        }
      }
      return evicted;
    });
  }

  public getSnapshot(): MlCoordinatorSnapshot {
    const engines: MlEngineStatus[] = [];
    let loadedCount = 0;
    let estimatedRamMb = 0;
    let reservedCount = 0;
    let reservedRamMb = 0;

    for (const entry of this.entries.values()) {
      const loaded = entry.engine.isReady();
      if (loaded) {
        loadedCount += 1;
        estimatedRamMb += entry.engine.weightMb;
      }
      if (!loaded && entry.activeOps > 0) {
        reservedCount += 1;
        reservedRamMb += entry.engine.weightMb;
      }
      engines.push({
        id: entry.engine.id,
        label: entry.engine.label,
        weightMb: entry.engine.weightMb,
        loaded,
        activeOps: entry.activeOps,
        lastUsedAt: entry.lastUsedMs > 0 ? new Date(entry.lastUsedMs).toISOString() : null,
      });
    }

    return {
      maxLoadedModels: this.maxLoadedModels,
      maxRamMb: this.maxRamMb,
      loadedCount,
      estimatedRamMb,
      reservedCount,
      reservedRamMb,
      evictions: this.evictions,
      engines,
    };
  }
}
