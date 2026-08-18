import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CapabilityArtifactSchema, sampleBalanceCapability, type CapabilityArtifactV1 } from "../src/contracts.js";
import { runReplay } from "../src/replay.js";
import { startAutomationServer, type RunningServer } from "../src/server.js";

function capabilityForScenario(scenario: string): CapabilityArtifactV1 {
  const artifact = structuredClone(sampleBalanceCapability);
  const navigate = artifact.steps[0];
  if (navigate?.kind === "navigate") navigate.url = `http://127.0.0.1:4173/legacy/member?scenario=${scenario}`;
  return CapabilityArtifactSchema.parse(artifact);
}

describe("deterministic replay", () => {
  let running: RunningServer;
  let evidenceDir: string;

  beforeAll(async () => {
    running = await startAutomationServer({ port: 4173 });
    evidenceDir = await mkdtemp(join(tmpdir(), "computer-use-replay-"));
  });

  afterAll(async () => {
    await running.close();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it("replays the artifact successfully and extracts a typed currency output", async () => {
    const result = await runReplay({
      artifact: capabilityForScenario("happy"),
      inputs: { memberId: "100234" },
      evidenceDir,
      headless: true,
    });

    expect(result.status).toBe("success");
    expect(result.outputs).toEqual({ savingsBalance: "1245.67" });
    expect(result.executedSteps).toHaveLength(5);
  }, 15_000);

  it("returns member_not_found as a business outcome instead of a crash", async () => {
    const result = await runReplay({
      artifact: capabilityForScenario("happy"),
      inputs: { memberId: "999999" },
      evidenceDir,
      headless: true,
    });

    expect(result.status).toBe("business_outcome");
    expect(result.outcomeCode).toBe("member_not_found");
    expect(result.failure).toBeUndefined();
  }, 15_000);

  it("classifies a permission denial as a hard surface failure with evidence", async () => {
    const result = await runReplay({
      artifact: capabilityForScenario("permission_denied"),
      inputs: { memberId: "100234" },
      evidenceDir,
      headless: true,
    });

    expect(result.status).toBe("failure");
    expect(result.failure?.kind).toBe("permission_denied");
    expect(result.failure?.evidencePaths.some((path) => path.endsWith("failure.png"))).toBe(true);
  }, 15_000);

  it("recovers from a known transient delay with bounded waiting", async () => {
    const result = await runReplay({
      artifact: capabilityForScenario("transient"),
      inputs: { memberId: "100235" },
      evidenceDir,
      headless: true,
    });

    expect(result.status).toBe("success");
    expect(result.outputs).toEqual({ savingsBalance: "42.00" });
  }, 15_000);
});
