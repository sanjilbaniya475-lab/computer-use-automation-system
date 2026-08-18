import { mkdir, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { chromium } from "playwright";
import { FixtureDecisionProvider, runDiscovery } from "./discovery.js";
import { redactRecord } from "./policy.js";
import { runReplay } from "./replay.js";
import { startAutomationServer } from "./server.js";

void generate().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Evidence generation failed");
  process.exitCode = 1;
});

async function generate(): Promise<void> {
  const evidenceRoot = resolve("evidence");
  await mkdir(evidenceRoot, { recursive: true });
  const running = await startAutomationServer({ port: 4173 });
  try {
    const discovery = await runDiscovery({
      goal: "Look up the supplied member and return the savings balance",
      target: `${running.baseUrl}/legacy/member`,
      inputs: { memberId: "100234" },
      provider: new FixtureDecisionProvider(),
      evidenceDir: resolve("evidence/fixture-discovery"),
      headless: true,
    });
    await writeJson(resolve("evidence/artifact.json"), discovery.artifact);

    const success = await runReplay({ artifact: discovery.artifact, inputs: { memberId: "100234" }, evidenceDir: resolve("evidence/replay"), headless: true });
    const notFound = await runReplay({ artifact: discovery.artifact, inputs: { memberId: "999999" }, evidenceDir: resolve("evidence/replay"), headless: true });
    const transientArtifact = withScenario(discovery.artifact, "transient");
    const transient = await runReplay({ artifact: transientArtifact, inputs: { memberId: "100235" }, evidenceDir: resolve("evidence/replay"), headless: true });
    const permissionArtifact = withScenario(discovery.artifact, "permission_denied");
    const permissionDenied = await runReplay({ artifact: permissionArtifact, inputs: { memberId: "100234" }, evidenceDir: resolve("evidence/replay"), headless: true });
    const handoff = await generateHandoffEvidence(running.baseUrl);

    await writeJson(resolve("evidence/replay-success.json"), portablePaths(redactRecord(success)));
    await writeJson(resolve("evidence/replay-not-found.json"), portablePaths(redactRecord(notFound)));
    await writeJson(resolve("evidence/replay-transient.json"), portablePaths(redactRecord(transient)));
    await writeJson(resolve("evidence/replay-permission-denied.json"), portablePaths(redactRecord(permissionDenied)));
    await writeJson(resolve("evidence/handoff.json"), handoff);
    await writeJson(resolve("evidence/manifest.json"), {
      generatedAt: new Date().toISOString(),
      target: "local synthetic CoreServ 2000 surface",
      discovery: {
        runId: discovery.runId,
        provider: discovery.artifact.provenance.model,
        evidenceDir: relative(process.cwd(), discovery.evidenceDir),
        genuineLiveModelRun: false,
        note: "This is an actual browser execution using the deterministic offline decision fixture. Run demo:discover with OPENAI_API_KEY to produce the mandatory genuine model evidence.",
      },
      replay: {
        success: { runId: success.runId, status: success.status },
        notFound: { runId: notFound.runId, status: notFound.status, outcomeCode: notFound.outcomeCode },
        transient: { runId: transient.runId, status: transient.status },
        permissionDenied: { runId: permissionDenied.runId, status: permissionDenied.status, failureKind: permissionDenied.failure?.kind },
      },
      handoff: {
        state: handoff.state,
        humanActionCount: Array.isArray(handoff.humanActions) ? handoff.humanActions.length : 0,
      },
    });
    console.log("Generated actual offline discovery, replay, failure, and handoff evidence under evidence/.");
  } finally {
    await running.close();
  }
}

function withScenario<T extends { steps: Array<{ kind: string; url?: string }> }>(artifact: T, scenario: string): T {
  const copy = structuredClone(artifact);
  const navigate = copy.steps.find((step) => step.kind === "navigate");
  if (navigate) navigate.url = `http://127.0.0.1:4173/legacy/member?scenario=${scenario}`;
  return copy;
}

async function generateHandoffEvidence(baseUrl: string): Promise<Record<string, unknown>> {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const target = await context.newPage();
    await target.goto(`${baseUrl}/legacy/member?scenario=session_expired`);
    const workspace = target.frameLocator('iframe[name="workspace"]');
    await workspace.getByLabel("Member number").fill("100234");
    await workspace.getByRole("button", { name: "Find Member" }).click();
    await post(baseUrl, "/api/runs/demo-run/request", { reason: "session_expired", stepId: "search-member" });
    await post(baseUrl, "/api/runs/demo-run/claim", { token: "demo-handoff-token", operator: "fixture-operator" });
    await workspace.getByRole("button", { name: "Restore session" }).click();
    await post(baseUrl, "/api/runs/demo-run/human-action", { token: "demo-handoff-token", kind: "click", target: "Restore session" });
    await post(baseUrl, "/api/runs/demo-run/resume", { token: "demo-handoff-token" });
    await post(baseUrl, "/api/runs/demo-run/automation-resumed", {});
    await workspace.getByRole("button", { name: "Find Member" }).click();
    await workspace.getByText("Member record loaded.").waitFor({ state: "visible" });
    const operator = await context.newPage();
    await operator.goto(`${baseUrl}/operator?runId=demo-run&token=demo-handoff-token`);
    await operator.screenshot({ path: resolve("evidence/handoff-operator.png"), fullPage: true });
    return redactRecord(await (await fetch(`${baseUrl}/api/runs/demo-run`)).json()) as Record<string, unknown>;
  } finally {
    await browser.close();
  }
}

async function post(baseUrl: string, path: string, body: Record<string, unknown>): Promise<void> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Evidence handoff request failed: ${path}`);
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function portablePaths<T>(value: T): T {
  const root = `${process.cwd()}/`;
  return JSON.parse(JSON.stringify(value, (_key, candidate: unknown) => {
    if (typeof candidate === "string" && candidate.startsWith(root)) return candidate.slice(root.length);
    return candidate;
  })) as T;
}
