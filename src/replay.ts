import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { chromium, type FrameLocator, type Locator, type Page } from "playwright";
import {
  CapabilityArtifactSchema,
  interpolateTemplate,
  type CapabilityArtifactV1,
  type ReplayStep,
  type TargetRef,
} from "./contracts.js";
import { EvidenceWriter } from "./evidence.js";
import { defaultPolicy, enforceAction, PolicyViolation, type AutomationPolicy } from "./policy.js";
import type { ExecutionResult, FailureKind, StepExecution } from "./result.js";

export interface ReplayOptions {
  artifact: CapabilityArtifactV1;
  inputs: Record<string, string | number | boolean>;
  evidenceDir: string;
  headless?: boolean;
  policy?: AutomationPolicy;
}

class SurfaceConditionError extends Error {
  constructor(readonly kind: FailureKind | "member_not_found", message: string) {
    super(message);
  }
}

export async function runReplay(options: ReplayOptions): Promise<ExecutionResult> {
  const artifact = CapabilityArtifactSchema.parse(options.artifact);
  const policy = options.policy ?? defaultPolicy;
  validateInputs(artifact, options.inputs);

  const runId = `replay-${randomUUID()}`;
  const startedAt = new Date().toISOString();
  const runDirectory = join(options.evidenceDir, runId);
  await mkdir(runDirectory, { recursive: true });
  const evidence = new EvidenceWriter(runDirectory);
  await evidence.initialize();
  const executedSteps: StepExecution[] = [];
  const outputs: Record<string, string | number | boolean> = {};
  const browser = await chromium.launch({ headless: options.headless ?? true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();

  await evidence.event({ runId, type: "replay_started", detail: { capabilityId: artifact.capability.id, inputNames: Object.keys(options.inputs) } });

  try {
    for (const step of artifact.steps) {
      const started = Date.now();
      try {
        const attempts = await executeWithRetries(page, step, options.inputs, outputs, policy);
        executedSteps.push({
          stepId: step.id,
          status: attempts > 1 ? "recovered" : "completed",
          attempts,
          durationMs: Date.now() - started,
        });
        await evidence.event({ runId, type: "step_completed", stepId: step.id, detail: { kind: step.kind, attempts } });
      } catch (error) {
        if (error instanceof SurfaceConditionError && error.kind === "member_not_found") {
          await evidence.event({ runId, type: "business_outcome", stepId: step.id, detail: { code: "member_not_found" } });
          return finishResult({
            runId,
            artifact,
            status: "business_outcome",
            outcomeCode: "member_not_found",
            outputs,
            executedSteps,
            startedAt,
            evidenceDir: runDirectory,
          });
        }

        const failureKind = classifyError(error);
        const screenshotPath = evidence.path("failure.png");
        await captureRedactedScreenshot(page, screenshotPath);
        await evidence.event({
          runId,
          type: "run_failed",
          stepId: step.id,
          detail: { kind: failureKind, observed: errorMessage(error), screenshotPath: relative(process.cwd(), screenshotPath) },
        });
        return finishResult({
          runId,
          artifact,
          status: "failure",
          outputs,
          executedSteps,
          startedAt,
          evidenceDir: runDirectory,
          failure: {
            kind: failureKind,
            stepId: step.id,
            expected: describeExpectation(step),
            observed: errorMessage(error),
            evidencePaths: [evidence.logPath, screenshotPath],
          },
        });
      }
    }

    await evidence.event({ runId, type: "replay_completed", detail: { outputNames: Object.keys(outputs) } });
    return finishResult({ runId, artifact, status: "success", outputs, executedSteps, startedAt, evidenceDir: runDirectory });
  } finally {
    await browser.close();
  }
}

async function executeWithRetries(
  page: Page,
  step: ReplayStep,
  inputs: Record<string, string | number | boolean>,
  outputs: Record<string, string | number | boolean>,
  policy: AutomationPolicy,
): Promise<number> {
  const maxAttempts = step.retries + 1;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await executeStep(page, step, inputs, outputs, policy);
      return attempt;
    } catch (error) {
      lastError = error;
      if (error instanceof SurfaceConditionError || error instanceof PolicyViolation || attempt === maxAttempts) throw error;
      await page.waitForTimeout(Math.min(200 * attempt, 600));
    }
  }
  throw lastError;
}

async function executeStep(
  page: Page,
  step: ReplayStep,
  inputs: Record<string, string | number | boolean>,
  outputs: Record<string, string | number | boolean>,
  policy: AutomationPolicy,
): Promise<void> {
  if (step.kind === "navigate") {
    const url = interpolateTemplate(step.url, inputs);
    enforceAction(policy, { action: "navigate", risk: step.risk, url });
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: step.timeoutMs });
    return;
  }

  const action = step.kind === "extract" || step.kind === "checkpoint" ? "read" : step.kind === "wait" ? "wait" : step.kind;
  enforceAction(policy, { action, risk: step.risk, url: page.url() });

  if (step.kind === "wait") {
    await waitForBodyText(page, step.condition, step.timeoutMs);
    return;
  }

  const locator = await resolveLocator(page, step.target, step.timeoutMs);
  if (step.kind === "fill") {
    await locator.fill(interpolateTemplate(step.value, inputs), { timeout: step.timeoutMs });
  } else if (step.kind === "click") {
    await locator.click({ timeout: step.timeoutMs });
  } else if (step.kind === "press") {
    await locator.press(step.key, { timeout: step.timeoutMs });
  } else if (step.kind === "extract") {
    const raw = (await locator.innerText({ timeout: step.timeoutMs })).trim();
    outputs[step.output] = parseOutput(raw, step.parser);
  } else if (step.kind === "checkpoint") {
    if (!(await locator.isVisible())) throw new SurfaceConditionError("checkpoint_failed", "Checkpoint target is not visible");
    const bodyText = await surfaceText(page);
    if (!bodyText.includes(step.expected)) {
      throw new SurfaceConditionError("checkpoint_failed", `Checkpoint text not observed: ${step.expected}`);
    }
  }
}

async function resolveLocator(page: Page, target: TargetRef, timeoutMs: number): Promise<Locator> {
  const deadline = Date.now() + timeoutMs;
  do {
    const scope = frameScope(page, target.framePath);
    for (const strategy of [...target.strategies].sort((left, right) => right.confidence - left.confidence)) {
      const locator = locatorForStrategy(scope, strategy.kind, strategy.value);
      if (!locator) continue;
      const count = await locator.count();
      if (count === 1 && await locator.isVisible()) return locator;
    }
    const condition = await inspectSurface(page);
    if (condition) throw condition;
    await page.waitForTimeout(100);
  } while (Date.now() < deadline);
  throw new SurfaceConditionError("locator_not_found", `No unique stable locator matched ${target.fingerprint}`);
}

type LocatorScope = Page | FrameLocator;
type PlaywrightRole = Parameters<Page["getByRole"]>[0];

function frameScope(page: Page, framePath: string[]): LocatorScope {
  let scope: LocatorScope = page;
  for (const selector of framePath) scope = scope.frameLocator(selector);
  return scope;
}

function locatorForStrategy(scope: LocatorScope, kind: TargetRef["strategies"][number]["kind"], value: string): Locator | undefined {
  if (kind === "label") return scope.getByLabel(value, { exact: true });
  if (kind === "text") return scope.getByText(value, { exact: false });
  if (kind === "structural") return scope.locator(value);
  if (kind === "accessibility") {
    const separator = value.indexOf(":");
    if (separator < 1) return undefined;
    return scope.getByRole(value.slice(0, separator) as PlaywrightRole, { name: value.slice(separator + 1), exact: true });
  }
  return undefined;
}

async function inspectSurface(page: Page): Promise<SurfaceConditionError | undefined> {
  const text = await surfaceText(page);
  if (text.includes("Member not found")) return new SurfaceConditionError("member_not_found", "No member matched the supplied identifier");
  if (text.includes("Permission denied")) return new SurfaceConditionError("permission_denied", "The application denied permission for this inquiry");
  if (text.includes("Validation error")) return new SurfaceConditionError("validation_error", "The application rejected the supplied value");
  if (text.includes("Session expired")) return new SurfaceConditionError("session_expired", "The live session requires human re-authentication");
  if (text.includes("Unexpected confirmation")) return new SurfaceConditionError("unexpected_dialog", "An unknown confirmation dialog blocked replay");
  if (text.includes("Host application error")) return new SurfaceConditionError("surface_error", "The host application reported an error");
  return undefined;
}

async function surfaceText(page: Page): Promise<string> {
  const frames = page.frames();
  const chunks: string[] = [];
  for (const frame of frames) {
    try {
      chunks.push(await frame.locator("body").innerText({ timeout: 500 }));
    } catch {
      // A frame can detach during navigation; the next polling iteration re-observes it.
    }
  }
  return chunks.join("\n");
}

async function waitForBodyText(page: Page, expected: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  do {
    if ((await surfaceText(page)).includes(expected)) return;
    await page.waitForTimeout(100);
  } while (Date.now() < deadline);
  throw new SurfaceConditionError("timeout", `Timed out waiting for: ${expected}`);
}

function parseOutput(raw: string, parser: "text" | "currency" | "number"): string | number {
  if (parser === "text") return raw;
  const normalized = raw.replace(/[$,\s]/g, "");
  const value = Number(normalized);
  if (!Number.isFinite(value)) throw new Error(`Unable to parse ${parser} output`);
  return parser === "currency" ? value.toFixed(2) : value;
}

async function captureRedactedScreenshot(page: Page, path: string): Promise<void> {
  const mask: Locator[] = [page.locator('[data-sensitive="true"]')];
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    mask.push(frame.locator('[data-sensitive="true"]'));
  }
  await page.screenshot({ path, fullPage: true, mask });
}

function validateInputs(artifact: CapabilityArtifactV1, inputs: Record<string, string | number | boolean>): void {
  for (const field of artifact.contract.inputs) {
    if (inputs[field.name] === undefined) throw new Error(`Missing required input: ${field.name}`);
  }
}

function classifyError(error: unknown): FailureKind {
  if (error instanceof SurfaceConditionError) return error.kind === "member_not_found" ? "surface_error" : error.kind;
  if (error instanceof PolicyViolation) return "policy_denied";
  if (error instanceof Error && /timeout/i.test(error.message)) return "timeout";
  return "surface_error";
}

function describeExpectation(step: ReplayStep): string {
  if (step.kind === "checkpoint") return step.expected;
  if (step.kind === "navigate") return step.url;
  if (step.kind === "wait") return step.condition;
  return "Stable target matching the recorded locator bundle";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown replay error";
}

function finishResult(input: Omit<ExecutionResult, "capabilityId" | "finishedAt"> & { artifact: CapabilityArtifactV1 }): ExecutionResult {
  const { artifact, ...result } = input;
  return {
    ...result,
    capabilityId: artifact.capability.id,
    finishedAt: new Date().toISOString(),
  };
}
