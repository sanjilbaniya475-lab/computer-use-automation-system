export type ActionType = "navigate" | "click" | "fill" | "press" | "read" | "wait";
export type RiskClass = "safe" | "risky" | "irreversible";

export interface AutomationPolicy {
  id: string;
  allowedOrigins: string[];
  allowedPathPrefixes: string[];
  allowedActions: ActionType[];
  riskyActionMode: "block" | "require_approval";
}

export interface PolicyAction {
  action: ActionType;
  risk: RiskClass;
  url: string;
  approved?: boolean;
}

export class PolicyViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyViolation";
  }
}

export const defaultPolicy: AutomationPolicy = {
  id: "local-legacy-bank",
  allowedOrigins: ["http://127.0.0.1:4173", "http://localhost:4173"],
  allowedPathPrefixes: ["/legacy/", "/api/", "/operator"],
  allowedActions: ["navigate", "click", "fill", "press", "read", "wait"],
  riskyActionMode: "require_approval",
};

export function enforceAction(policy: AutomationPolicy, action: PolicyAction): void {
  const url = new URL(action.url);
  if (!policy.allowedOrigins.includes(url.origin)) {
    throw new PolicyViolation(`Origin is outside the allowlist: ${url.origin}`);
  }
  if (!policy.allowedPathPrefixes.some((prefix) => url.pathname.startsWith(prefix))) {
    throw new PolicyViolation(`Route is outside the allowlist: ${url.pathname}`);
  }
  if (!policy.allowedActions.includes(action.action)) {
    throw new PolicyViolation(`Action type is not allowed: ${action.action}`);
  }
  if (action.risk !== "safe" && !action.approved) {
    throw new PolicyViolation(`${action.risk} action requires human approval`);
  }
}

export function redactValue(value: string): string {
  return value
    .replace(/\b\d{6}\b/g, "[REDACTED_MEMBER_ID]")
    .replace(/\$\s?\d[\d,]*(?:\.\d{2})?/g, "[REDACTED_CURRENCY]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/\bsk-[A-Za-z0-9_-]+\b/g, "[REDACTED_SECRET]");
}

export function redactRecord<T>(record: T): T {
  return JSON.parse(redactValue(JSON.stringify(record))) as T;
}
