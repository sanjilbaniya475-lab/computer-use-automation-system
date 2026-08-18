import { describe, expect, it } from "vitest";
import { PolicyViolation, defaultPolicy, enforceAction, redactValue } from "../src/policy.js";

describe("policy guardrails", () => {
  it("allows safe actions on the configured local origin", () => {
    expect(() => enforceAction(defaultPolicy, {
      action: "read",
      risk: "safe",
      url: "http://127.0.0.1:4173/legacy/member",
    })).not.toThrow();
  });

  it("blocks navigation outside the allowlist", () => {
    expect(() => enforceAction(defaultPolicy, {
      action: "navigate",
      risk: "safe",
      url: "https://example.com/collect",
    })).toThrow(PolicyViolation);
  });

  it("requires approval for risky actions", () => {
    expect(() => enforceAction(defaultPolicy, {
      action: "click",
      risk: "risky",
      url: "http://127.0.0.1:4173/legacy/member",
    })).toThrow(/approval/i);
  });

  it("redacts member ids, balances, secrets, and bearer tokens", () => {
    const redacted = redactValue("Member 100234 has $1,245.67; token Bearer abc.def; key sk-secret");

    expect(redacted).not.toContain("100234");
    expect(redacted).not.toContain("1,245.67");
    expect(redacted).not.toContain("abc.def");
    expect(redacted).not.toContain("sk-secret");
  });
});
