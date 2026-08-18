import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FixtureDecisionProvider, runDiscovery } from "../src/discovery.js";
import { startAutomationServer, type RunningServer } from "../src/server.js";

describe("goal-driven discovery", () => {
  let running: RunningServer;
  let evidenceDir: string;

  beforeAll(async () => {
    running = await startAutomationServer({ port: 4173 });
    evidenceDir = await mkdtemp(join(tmpdir(), "computer-use-discovery-"));
  });

  afterAll(async () => {
    await running.close();
    await rm(evidenceDir, { recursive: true, force: true });
  });

  it("discovers a live UI flow and records a parameterized artifact", async () => {
    const result = await runDiscovery({
      goal: "Look up member 100234 and return the savings balance",
      target: "http://127.0.0.1:4173/legacy/member",
      inputs: { memberId: "100234" },
      provider: new FixtureDecisionProvider(),
      evidenceDir,
      headless: true,
    });

    expect(result.outputs).toEqual({ savingsBalance: "1245.67" });
    expect(result.artifact.steps.map((step) => step.kind)).toEqual(["navigate", "fill", "click", "extract", "checkpoint"]);
    expect(JSON.stringify(result.artifact.steps)).toContain("{{memberId}}");
    expect(JSON.stringify(result.artifact.steps)).not.toContain("100234");

    const log = await readFile(join(result.evidenceDir, "run.jsonl"), "utf8");
    expect(log).toContain("model_decision");
    expect(log).toContain("{{memberId}}");
    expect(log).not.toContain("100234");
    expect(log).not.toContain("1,245.67");
  }, 15_000);
});
