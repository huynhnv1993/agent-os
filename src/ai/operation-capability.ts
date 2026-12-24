export type CapabilityStatus = "available" | "unsupported" | "unconfigured" | "degraded" | "unknown";
export type CapabilityEvidence = "not_checked" | "configuration_missing" | "adapter_unsupported"
  | "execution_succeeded" | "endpoint_unsupported" | "rate_limited" | "service_unavailable"
  | "access_rejected" | "request_rejected" | "unverified_result" | "expired";

export interface OperationCapability {
  operation: string;
  status: CapabilityStatus;
  checkedAt: string | null;
  expiresAt: string | null;
  evidence: CapabilityEvidence;
}

/** HTTP status is supplied by the transport, never extracted from model/error text. */
export class OperationHttpError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
    this.name = "OperationHttpError";
  }
}

const EVIDENCE_TTL_MS = 5 * 60_000;

/** Ephemeral evidence for one adapter instance. Reading never probes the provider. */
export class OperationCapabilityTracker {
  private readonly evidence = new Map<string, OperationCapability>();

  public snapshot(operation: string): OperationCapability {
    const previous = this.evidence.get(operation);
    if (!previous) return { operation, status: "unknown", checkedAt: null, expiresAt: null, evidence: "not_checked" };
    if (Date.now() >= Date.parse(previous.expiresAt!)) return { ...previous, status: "unknown", evidence: "expired" };
    return { ...previous };
  }

  public async observe<T>(operation: string, work: () => Promise<T>): Promise<T> {
    try {
      const result = await work();
      this.record(operation, "available", "execution_succeeded");
      return result;
    } catch (error) {
      const status = error instanceof OperationHttpError ? error.statusCode : undefined;
      if (status === 404 || status === 405 || status === 501) this.record(operation, "unsupported", "endpoint_unsupported");
      else if (status === 429) this.record(operation, "degraded", "rate_limited");
      else if (status !== undefined && status >= 500) this.record(operation, "degraded", "service_unavailable");
      else if (status === 401 || status === 403) this.record(operation, "degraded", "access_rejected");
      else this.record(operation, "unknown", status === undefined ? "unverified_result" : "request_rejected");
      throw error;
    }
  }

  private record(operation: string, status: CapabilityStatus, evidence: CapabilityEvidence): void {
    const now = Date.now();
    this.evidence.set(operation, { operation, status, evidence,
      checkedAt: new Date(now).toISOString(), expiresAt: new Date(now + EVIDENCE_TTL_MS).toISOString() });
  }
}
