import { aiActionSchema, type AiAction } from "./action-schema.js";
import { ADMIN_ONLY_ACTIONS } from "./action-policy.js";
import { z } from "zod";
import type { OperationCapability } from "./operation-capability.js";

export function describeTools(names: readonly string[], capabilities: readonly OperationCapability[] = []): string {
  return JSON.stringify(aiActionSchema.options.filter((schema) => names.includes(schema.shape.type.value))
    .map((schema) => ({ ...z.toJSONSchema(schema, { io: "input", target: "draft-7" }),
      "x-operation-capability": capabilities.find(item => item.operation === schema.shape.type.value) ?? {
        operation: schema.shape.type.value, status: "unknown", checkedAt: null, expiresAt: null, evidence: "not_checked",
      },
    })));
}

export function discoverTools(names: readonly string[], isAdmin: boolean): AiAction["type"][] {
  return aiActionSchema.options.map((schema) => schema.shape.type.value)
    .filter((name) => names.includes(name) && (isAdmin || !ADMIN_ONLY_ACTIONS.has(name)));
}

export function formatToolCatalog(isAdmin: boolean, capabilities: readonly OperationCapability[] = []): string {
  const byOperation = new Map(capabilities.map(item => [item.operation, item]));
  const lines = aiActionSchema.options.filter((schema) => isAdmin || !ADMIN_ONLY_ACTIONS.has(schema.shape.type.value))
    .map((schema) => {
      const name = schema.shape.type.value;
      const capability = byOperation.get(name);
      return `${name}: ${schema.description ?? name.replaceAll("_", " ")}${capability ? ` [runtime=${JSON.stringify(capability)}]` : ""}`;
    });
  return ["Schema availability is not runtime readiness. Unless evidence is listed, status=unknown, checkedAt=null. Health checks and old conversations do not attest an operation. Available means a recent successful operation, not guaranteed future success or permission.", ...lines].join("\n");
}
