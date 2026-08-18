import { z } from "zod";

export const LocatorStrategySchema = z.object({
  kind: z.enum(["accessibility", "label", "text", "structural", "visual", "coordinate"]),
  value: z.string().min(1),
  confidence: z.number().min(0).max(1),
});

export const TargetRefSchema = z.object({
  surface: z.enum(["web", "legacy_web", "desktop"]),
  framePath: z.array(z.string()).default([]),
  strategies: z.array(LocatorStrategySchema).min(1),
  fingerprint: z.string().min(1),
});

const BaseStepSchema = z.object({
  id: z.string().min(1),
  timeoutMs: z.number().int().positive().default(5_000),
  retries: z.number().int().min(0).max(3).default(1),
  risk: z.enum(["safe", "risky", "irreversible"]).default("safe"),
});

export const ReplayStepSchema = z.discriminatedUnion("kind", [
  BaseStepSchema.extend({ kind: z.literal("navigate"), url: z.string().min(1) }),
  BaseStepSchema.extend({ kind: z.literal("click"), target: TargetRefSchema }),
  BaseStepSchema.extend({ kind: z.literal("fill"), target: TargetRefSchema, value: z.string() }),
  BaseStepSchema.extend({ kind: z.literal("press"), target: TargetRefSchema, key: z.string().min(1) }),
  BaseStepSchema.extend({
    kind: z.literal("extract"),
    target: TargetRefSchema,
    output: z.string().min(1),
    parser: z.enum(["text", "currency", "number"]),
  }),
  BaseStepSchema.extend({ kind: z.literal("wait"), condition: z.string().min(1) }),
  BaseStepSchema.extend({ kind: z.literal("checkpoint"), target: TargetRefSchema, expected: z.string().min(1) }),
]);

export type ReplayStep = z.infer<typeof ReplayStepSchema>;
export type TargetRef = z.infer<typeof TargetRefSchema>;

const ContractFieldSchema = z.object({
  name: z.string().min(1),
  type: z.enum(["string", "number", "currency", "boolean"]),
  description: z.string().min(1),
  sensitive: z.boolean().default(false),
});

export const CapabilityArtifactSchema = z.object({
  schemaVersion: z.literal("1.0"),
  capability: z.object({
    id: z.string().min(1),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    name: z.string().min(1),
    description: z.string().min(1),
    approval: z.enum(["draft", "approved"]),
    app: z.object({
      vendor: z.string().min(1),
      product: z.string().min(1),
      variant: z.string().min(1),
      versionRange: z.string().min(1),
    }),
  }),
  contract: z.object({
    inputs: z.array(ContractFieldSchema).min(1),
    outputs: z.array(ContractFieldSchema).min(1),
    outcomes: z.array(z.object({ code: z.string().min(1), description: z.string().min(1) })),
  }),
  policy: z.object({ id: z.string().min(1), version: z.string().min(1) }),
  steps: z.array(ReplayStepSchema).min(1),
  provenance: z.object({
    discoveryRunId: z.string().min(1),
    model: z.string().min(1),
    createdAt: z.string().datetime(),
    observationHash: z.string().min(1),
  }),
}).superRefine((artifact, context) => {
  if (artifact.steps.at(-1)?.kind !== "checkpoint") {
    context.addIssue({ code: "custom", message: "Artifact must end with a checkpoint step", path: ["steps"] });
  }
});

export type CapabilityArtifactV1 = z.infer<typeof CapabilityArtifactSchema>;

const memberIdTarget: TargetRef = {
  surface: "legacy_web",
  framePath: ["iframe[name=workspace]"],
  strategies: [
    { kind: "label", value: "Member number", confidence: 0.98 },
    { kind: "accessibility", value: "textbox:Member number", confidence: 0.94 },
    { kind: "structural", value: "form[name=memberLookup] input[name=member_no]", confidence: 0.7 },
  ],
  fingerprint: "input:text:member-number",
};

const searchTarget: TargetRef = {
  surface: "legacy_web",
  framePath: ["iframe[name=workspace]"],
  strategies: [
    { kind: "accessibility", value: "button:Find Member", confidence: 0.98 },
    { kind: "text", value: "Find Member", confidence: 0.9 },
    { kind: "structural", value: "form[name=memberLookup] button[type=submit]", confidence: 0.72 },
  ],
  fingerprint: "button:find-member",
};

const balanceTarget: TargetRef = {
  surface: "legacy_web",
  framePath: ["iframe[name=workspace]"],
  strategies: [
    { kind: "structural", value: "td[data-field=savings-balance]", confidence: 0.99 },
    { kind: "accessibility", value: "cell:Savings balance", confidence: 0.6 },
    { kind: "text", value: "Savings balance", confidence: 0.5 },
  ],
  fingerprint: "cell:currency:savings-balance",
};

export const sampleBalanceCapability = {
  schemaVersion: "1.0",
  capability: {
    id: "legacy-bank.member-balance.lookup",
    version: "1.0.0",
    name: "Look up member savings balance",
    description: "Find a synthetic member and return the current savings balance.",
    approval: "draft",
    app: { vendor: "Interface Demo", product: "CoreServ 2000", variant: "base", versionRange: ">=1 <2" },
  },
  contract: {
    inputs: [{ name: "memberId", type: "string", description: "Synthetic six-digit member number", sensitive: true }],
    outputs: [{ name: "savingsBalance", type: "currency", description: "Current synthetic savings balance", sensitive: true }],
    outcomes: [{ code: "member_not_found", description: "No member matches the supplied identifier" }],
  },
  policy: { id: "local-legacy-bank", version: "1.0" },
  steps: [
    { id: "open-member-search", kind: "navigate", url: "http://127.0.0.1:4173/legacy/member", timeoutMs: 5_000, retries: 1, risk: "safe" },
    { id: "enter-member-id", kind: "fill", target: memberIdTarget, value: "{{memberId}}", timeoutMs: 5_000, retries: 1, risk: "safe" },
    { id: "search-member", kind: "click", target: searchTarget, timeoutMs: 5_000, retries: 2, risk: "safe" },
    { id: "extract-balance", kind: "extract", target: balanceTarget, output: "savingsBalance", parser: "currency", timeoutMs: 5_000, retries: 1, risk: "safe" },
    { id: "verify-member-detail", kind: "checkpoint", target: balanceTarget, expected: "Savings balance", timeoutMs: 5_000, retries: 1, risk: "safe" },
  ],
  provenance: {
    discoveryRunId: "fixture-discovery-run",
    model: "fixture-model",
    createdAt: "2026-08-17T00:00:00.000Z",
    observationHash: "sha256:fixture",
  },
} satisfies CapabilityArtifactV1;

export function interpolateTemplate(template: string, inputs: Record<string, string | number | boolean>): string {
  return template.replace(/\{\{([a-zA-Z][a-zA-Z0-9_]*)\}\}/g, (_match, name: string) => {
    const value = inputs[name];
    if (value === undefined) throw new Error(`Missing required input: ${name}`);
    return String(value);
  });
}
