import { describe, expect, it } from "vitest";
import {
  CapabilityArtifactSchema,
  interpolateTemplate,
  sampleBalanceCapability,
} from "../src/contracts.js";

describe("CapabilityArtifactV1", () => {
  it("accepts the versioned balance lookup capability", () => {
    const parsed = CapabilityArtifactSchema.parse(sampleBalanceCapability);

    expect(parsed.schemaVersion).toBe("1.0");
    expect(parsed.contract.inputs[0]?.name).toBe("memberId");
    expect(parsed.steps.at(-1)?.kind).toBe("checkpoint");
  });

  it("rejects artifacts without a checkpoint", () => {
    const invalid = { ...sampleBalanceCapability, steps: sampleBalanceCapability.steps.slice(0, -1) };

    expect(() => CapabilityArtifactSchema.parse(invalid)).toThrow(/checkpoint/i);
  });

  it("interpolates declared inputs without persisting their concrete value", () => {
    expect(interpolateTemplate("{{memberId}}", { memberId: "100234" })).toBe("100234");
    expect(sampleBalanceCapability.steps.some((step) => JSON.stringify(step).includes("100234"))).toBe(false);
  });
});
