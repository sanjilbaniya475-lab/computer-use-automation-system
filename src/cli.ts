import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { CapabilityArtifactSchema } from "./contracts.js";
import { FixtureDecisionProvider, OpenAIDecisionProvider, runDiscovery } from "./discovery.js";
import { runReplay } from "./replay.js";
import { startAutomationServer } from "./server.js";

const [command = "help", ...argumentsList] = process.argv.slice(2);

void main(command, argumentsList).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Unknown command failure");
  process.exitCode = 1;
});

async function main(selectedCommand: string, args: string[]): Promise<void> {
  if (selectedCommand === "serve") {
    const running = await startAutomationServer({ port: environmentPort() });
    console.log(`Local surfaces: ${running.baseUrl}/legacy/member`);
    console.log(`Operator console: ${running.baseUrl}/operator?runId=demo-run&token=demo-handoff-token`);
    await new Promise(() => undefined);
    return;
  }
  if (selectedCommand === "discover") return discover(args);
  if (selectedCommand === "replay") return replay(args);
  if (selectedCommand === "handoff") return handoff(args);
  printHelp();
}

async function discover(args: string[]): Promise<void> {
  const fixture = hasFlag(args, "--fixture");
  const port = environmentPort();
  const running = await startAutomationServer({ port });
  try {
    const inputs = parseInputs(args);
    const goal = option(args, "--goal") ?? "Look up the supplied member and return the savings balance";
    const model = process.env.OPENAI_MODEL ?? "gpt-5.6-sol";
    const apiKey = process.env.OPENAI_API_KEY;
    if (!fixture && !apiKey) {
      throw new Error("OPENAI_API_KEY is required for genuine discovery. Use --fixture only for offline verification.");
    }
    const provider = fixture ? new FixtureDecisionProvider() : new OpenAIDecisionProvider(model, apiKey ?? "");
    const evidenceRoot = resolve(option(args, "--evidence") ?? (fixture ? "evidence/fixture-discovery" : "evidence/live-discovery"));
    const result = await runDiscovery({
      goal,
      target: `${running.baseUrl}/legacy/member`,
      inputs,
      provider,
      evidenceDir: evidenceRoot,
      headless: shouldRunHeadless(args),
    });
    const artifactPath = resolve(option(args, "--artifact") ?? "evidence/artifact.json");
    await writeFile(artifactPath, `${JSON.stringify(result.artifact, null, 2)}\n`, "utf8");
    console.log(JSON.stringify({
      status: "success",
      runId: result.runId,
      provider: provider.model,
      artifactPath,
      evidenceDir: result.evidenceDir,
      outputs: result.outputs,
    }, null, 2));
  } finally {
    await running.close();
  }
}

async function replay(args: string[]): Promise<void> {
  const artifactPath = resolve(option(args, "--artifact") ?? "evidence/artifact.json");
  const artifact = CapabilityArtifactSchema.parse(JSON.parse(await readFile(artifactPath, "utf8")));
  const port = environmentPort();
  const running = await startAutomationServer({ port });
  try {
    const inputs = parseInputs(args);
    const scenario = option(args, "--scenario") ?? "happy";
    const replayArtifact = structuredClone(artifact);
    const navigate = replayArtifact.steps.find((step) => step.kind === "navigate");
    if (navigate?.kind === "navigate") navigate.url = `${running.baseUrl}/legacy/member?scenario=${encodeURIComponent(scenario)}`;
    const result = await runReplay({
      artifact: replayArtifact,
      inputs,
      evidenceDir: resolve(option(args, "--evidence") ?? "evidence/replay"),
      headless: shouldRunHeadless(args),
    });
    console.log(JSON.stringify(result, null, 2));
    if (result.status === "failure") process.exitCode = 1;
  } finally {
    await running.close();
  }
}

async function handoff(args: string[]): Promise<void> {
  const port = environmentPort();
  const running = await startAutomationServer({ port });
  const browser = await chromium.launch({ headless: shouldRunHeadless(args) });
  const context = await browser.newContext();
  await context.addInitScript(({ origin }) => {
    document.addEventListener("click", (event) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      void fetch(`${origin}/api/runs/demo-run/human-action`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "demo-handoff-token", kind: "click", target: target.innerText || target.getAttribute("aria-label") || target.tagName }),
      });
    }, true);
  }, { origin: running.baseUrl });
  try {
    const target = await context.newPage();
    await target.goto(`${running.baseUrl}/legacy/member?scenario=session_expired`);
    const workspace = target.frameLocator('iframe[name="workspace"]');
    await workspace.getByLabel("Member number").fill("100234");
    await workspace.getByRole("button", { name: "Find Member" }).click();
    await fetch(`${running.baseUrl}/api/runs/demo-run/request`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "session_expired", stepId: "search-member" }),
    });
    const operator = await context.newPage();
    await operator.goto(`${running.baseUrl}/operator?runId=demo-run&token=demo-handoff-token`);
    console.log("Automation paused. Claim control in the operator tab, restore the session in the existing target tab, then return control.");

    if (shouldRunHeadless(args)) {
      await fetch(`${running.baseUrl}/api/runs/demo-run/claim`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "demo-handoff-token", operator: "fixture-operator" }) });
      await workspace.getByRole("button", { name: "Restore session" }).click();
      await fetch(`${running.baseUrl}/api/runs/demo-run/resume`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "demo-handoff-token" }) });
    }

    await waitForRunState(running.baseUrl, "RESUMING", 120_000);
    await fetch(`${running.baseUrl}/api/runs/demo-run/automation-resumed`, { method: "POST" });
    await workspace.getByRole("button", { name: "Find Member" }).click();
    await workspace.getByText("Member record loaded.").waitFor({ state: "visible" });
    const state = await (await fetch(`${running.baseUrl}/api/runs/demo-run`)).json();
    console.log(JSON.stringify({ status: "resumed", state }, null, 2));
  } finally {
    await browser.close();
    await running.close();
  }
}

async function waitForRunState(baseUrl: string, expected: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  do {
    const state = await (await fetch(`${baseUrl}/api/runs/demo-run`)).json();
    if (state.state === expected) return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for handoff state ${expected}`);
}

function parseInputs(args: string[]): Record<string, string> {
  const inputs: Record<string, string> = {};
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--input") continue;
    const assignment = args[index + 1] ?? "";
    const separator = assignment.indexOf("=");
    if (separator < 1) throw new Error("--input must use name=value syntax");
    inputs[assignment.slice(0, separator)] = assignment.slice(separator + 1);
  }
  if (!inputs.memberId) inputs.memberId = "100234";
  return inputs;
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name);
}

function shouldRunHeadless(args: string[]): boolean {
  if (hasFlag(args, "--headed")) return false;
  if (hasFlag(args, "--headless")) return true;
  return process.env.HEADLESS !== "false";
}

function environmentPort(): number {
  const port = Number(process.env.AUTOMATION_PORT ?? "4173");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("AUTOMATION_PORT must be a valid TCP port");
  return port;
}

function printHelp(): void {
  console.log(`Computer-use automation system

Commands:
  npm run demo:discover -- --goal "..." --input memberId=100234
  npm run demo:fixture -- --input memberId=100234
  npm run demo:replay -- --artifact evidence/artifact.json --input memberId=100234
  npm run demo:handoff -- --headed`);
}
