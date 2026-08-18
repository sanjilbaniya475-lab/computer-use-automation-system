import { describe, expect, it } from "vitest";
import { HandoffController } from "../src/handoff.js";

describe("HandoffController", () => {
  it("enforces the automation-to-human-to-automation lease sequence", () => {
    const handoff = new HandoffController("run-1", "token-1");

    handoff.request({ reason: "session_expired", stepId: "search-member", evidencePath: "evidence/failure.png" });
    expect(handoff.snapshot().state).toBe("HUMAN_REQUESTED");

    handoff.claim("token-1", "operator@example.test");
    expect(handoff.snapshot().state).toBe("HUMAN_ACTIVE");

    handoff.recordHumanAction("token-1", { kind: "click", target: "Restore session" });
    handoff.resume("token-1");
    expect(handoff.snapshot().state).toBe("RESUMING");

    handoff.automationResumed();
    expect(handoff.snapshot().state).toBe("AUTOMATION_ACTIVE");
    expect(handoff.snapshot().humanActions).toHaveLength(1);
  });

  it("rejects an invalid operator token", () => {
    const handoff = new HandoffController("run-1", "token-1");
    handoff.request({ reason: "permission_denied", stepId: "extract-balance" });

    expect(() => handoff.claim("wrong-token", "operator@example.test")).toThrow(/token/i);
  });

  it("rejects unauthenticated human audit writes", () => {
    const handoff = new HandoffController("run-1", "token-1");
    handoff.request({ reason: "session_expired", stepId: "search-member" });
    handoff.claim("token-1", "operator@example.test");

    expect(() => handoff.recordHumanAction("wrong-token", { kind: "click", target: "Restore session" })).toThrow(/token/i);
  });
});
