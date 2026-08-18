import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import { chromium, type Frame, type Locator, type Page } from "playwright";
import { z } from "zod";
import {
  CapabilityArtifactSchema,
  interpolateTemplate,
  type CapabilityArtifactV1,
  type ReplayStep,
  type TargetRef,
} from "./contracts.js";
import { EvidenceWriter } from "./evidence.js";
import { defaultPolicy, enforceAction } from "./policy.js";

const AgentDecisionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("fill"), ref: z.string(), value: z.string(), reason: z.string() }),
  z.object({ action: z.literal("click"), ref: z.string(), reason: z.string() }),
  z.object({ action: z.literal("extract"), ref: z.string(), output: z.string(), parser: z.enum(["text", "currency", "number"]), reason: z.string() }),
  z.object({ action: z.literal("finish"), ref: z.string(), expected: z.string(), reason: z.string() }),
  z.object({ action: z.literal("escalate"), reason: z.string() }),
]);

export type AgentDecision = z.infer<typeof AgentDecisionSchema>;

export interface ObservedElement {
  ref: string;
  framePath: string[];
  role: string;
  name: string;
  text: string;
  value: string;
  selector: string;
  sensitive: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface SurfaceObservation {
  url: string;
  screenshotDataUrl: string;
  elements: ObservedElement[];
}

export interface DecisionContext {
  goal: string;
  inputNames: string[];
  outputNames: string[];
  step: number;
  maxSteps: number;
}

export interface DecisionProvider {
  readonly model: string;
  decide(observation: SurfaceObservation, context: DecisionContext): Promise<AgentDecision>;
}

export class FixtureDecisionProvider implements DecisionProvider {
  readonly model = "fixture-decision-provider";
  private filled = false;
  private clicked = false;
  private extracted = false;

  async decide(observation: SurfaceObservation): Promise<AgentDecision> {
    const input = observation.elements.find((element) => element.name === "Member number");
    const button = observation.elements.find((element) => element.name === "Find Member");
    const balance = observation.elements.find((element) => element.name === "Savings balance");
    if (!this.filled && input) {
      this.filled = true;
      return { action: "fill", ref: input.ref, value: "{{memberId}}", reason: "The member lookup requires the declared memberId input." };
    }
    if (!this.clicked && button) {
      this.clicked = true;
      return { action: "click", ref: button.ref, reason: "Submit the reversible member lookup." };
    }
    if (!this.extracted && balance) {
      this.extracted = true;
      return { action: "extract", ref: balance.ref, output: "savingsBalance", parser: "currency", reason: "The declared output is visible in the member detail." };
    }
    if (this.extracted && balance) {
      return { action: "finish", ref: balance.ref, expected: "Savings balance", reason: "The output exists and the success checkpoint is present." };
    }
    return { action: "escalate", reason: "The expected safe control is not present in the current observation." };
  }
}

export class OpenAIDecisionProvider implements DecisionProvider {
  private readonly client: OpenAI;

  constructor(readonly model: string, apiKey: string) {
    this.client = new OpenAI({ apiKey });
  }

  async decide(observation: SurfaceObservation, context: DecisionContext): Promise<AgentDecision> {
    const visibleObservation = observation.elements.map(({ ref, framePath, role, name, text, value, bounds }) => ({
      ref,
      framePath,
      role,
      name,
      text,
      value,
      bounds,
    }));
    const response = await this.client.responses.parse({
      model: this.model,
      reasoning: { effort: "medium" },
      safety_identifier: "local-computer-use-demo",
      instructions: [
        "Operate the provided local training UI one step at a time.",
        "Choose only a ref present in the observation.",
        "For input values use a {{parameterName}} placeholder; never request or repeat the concrete value.",
        "Use extract for declared outputs and finish only after the success state is visible.",
        "Escalate when blocked, when a risky action appears, or when no safe grounded action exists.",
        "The reason field must be a brief operational explanation, not hidden chain-of-thought.",
      ].join(" "),
      input: [{
        role: "user",
        content: [
          {
            type: "input_text",
            text: JSON.stringify({
              goal: context.goal,
              inputNames: context.inputNames,
              outputNames: context.outputNames,
              step: context.step,
              maxSteps: context.maxSteps,
              url: observation.url,
              elements: visibleObservation,
            }),
          },
          { type: "input_image", image_url: observation.screenshotDataUrl, detail: "low" },
        ],
      }],
      text: { format: zodTextFormat(AgentDecisionSchema, "surface_decision") },
      max_output_tokens: 600,
    });
    if (!response.output_parsed) throw new Error("OpenAI returned no structured surface decision");
    return AgentDecisionSchema.parse(response.output_parsed);
  }
}

export interface DiscoveryOptions {
  goal: string;
  target: string;
  inputs: Record<string, string | number | boolean>;
  provider: DecisionProvider;
  evidenceDir: string;
  headless?: boolean;
  maxSteps?: number;
}

export interface DiscoveryResult {
  runId: string;
  artifact: CapabilityArtifactV1;
  outputs: Record<string, string | number | boolean>;
  evidenceDir: string;
}

export async function runDiscovery(options: DiscoveryOptions): Promise<DiscoveryResult> {
  const runId = `discovery-${randomUUID()}`;
  const runDirectory = join(options.evidenceDir, runId);
  await mkdir(runDirectory, { recursive: true });
  const evidence = new EvidenceWriter(runDirectory);
  await evidence.initialize();
  const browser = await chromium.launch({ headless: options.headless ?? true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const steps: ReplayStep[] = [{
    id: "open-member-search",
    kind: "navigate",
    url: options.target,
    timeoutMs: 5_000,
    retries: 1,
    risk: "safe",
  }];
  const outputs: Record<string, string | number | boolean> = {};
  const trajectory: unknown[] = [];
  const maxSteps = options.maxSteps ?? 10;
  const safeGoal = parameterizeGoal(options.goal, options.inputs);

  enforceAction(defaultPolicy, { action: "navigate", risk: "safe", url: options.target });
  await page.goto(options.target, { waitUntil: "domcontentloaded" });
  await evidence.event({ runId, type: "discovery_started", detail: { goal: safeGoal, inputNames: Object.keys(options.inputs), model: options.provider.model } });

  try {
    for (let index = 0; index < maxSteps; index += 1) {
      const observation = await observeSurface(page);
      const screenshotPath = evidence.path(`observation-${String(index).padStart(2, "0")}.png`);
      await writeFile(screenshotPath, Buffer.from(observation.screenshotDataUrl.split(",")[1] ?? "", "base64"));
      const decision = await options.provider.decide(observation, {
        goal: safeGoal,
        inputNames: Object.keys(options.inputs),
        outputNames: ["savingsBalance"],
        step: index + 1,
        maxSteps,
      });
      trajectory.push({ elements: observation.elements.map((element) => ({ ref: element.ref, fingerprint: `${element.role}:${element.name}` })), decision });
      await evidence.event({ runId, type: "model_decision", detail: decision });

      if (decision.action === "escalate") throw new Error(`Human intervention required: ${decision.reason}`);
      const observed = observation.elements.find((element) => element.ref === decision.ref);
      if (!observed) throw new Error(`Decision referenced an element absent from the observation: ${decision.ref}`);
      const locator = locatorFromObservation(page, observed);
      const target = targetFromObservation(observed);

      if (decision.action === "fill") {
        const template = parameterize(decision.value, options.inputs);
        await locator.fill(interpolateTemplate(template, options.inputs));
        steps.push({ id: `fill-${steps.length}`, kind: "fill", target, value: template, timeoutMs: 5_000, retries: 1, risk: "safe" });
      } else if (decision.action === "click") {
        await locator.click();
        steps.push({ id: `click-${steps.length}`, kind: "click", target, timeoutMs: 5_000, retries: 2, risk: "safe" });
      } else if (decision.action === "extract") {
        const raw = (await locator.innerText()).trim();
        outputs[decision.output] = parseDiscoveredOutput(raw, decision.parser);
        steps.push({ id: `extract-${steps.length}`, kind: "extract", target, output: decision.output, parser: decision.parser, timeoutMs: 5_000, retries: 1, risk: "safe" });
      } else if (decision.action === "finish") {
        if (!(await locator.isVisible())) throw new Error("Model attempted to finish without a visible checkpoint");
        steps.push({ id: "verify-member-detail", kind: "checkpoint", target, expected: decision.expected, timeoutMs: 5_000, retries: 1, risk: "safe" });
        const artifact = buildArtifact(runId, options.provider.model, steps, trajectory);
        const artifactPath = evidence.path("artifact.json");
        await writeFile(artifactPath, `${JSON.stringify(artifact, null, 2)}\n`, "utf8");
        await evidence.event({ runId, type: "discovery_completed", detail: { artifactPath: relative(process.cwd(), artifactPath), outputNames: Object.keys(outputs) } });
        return { runId, artifact, outputs, evidenceDir: runDirectory };
      }
    }
    throw new Error(`Discovery stopped after max steps (${maxSteps})`);
  } finally {
    await browser.close();
  }
}

async function observeSurface(page: Page): Promise<SurfaceObservation> {
  const mask = page.frames().flatMap((frame) => [frame.locator('[data-sensitive="true"]')]);
  const screenshot = await page.screenshot({ fullPage: true, mask });
  const elements: ObservedElement[] = [];
  for (const frame of page.frames()) {
    const framePath = await getFramePath(frame, page);
    const observed = await frame.locator("input,button,[role],[data-field]").evaluateAll((nodes) => nodes.slice(0, 80).map((node) => {
      const element = node as HTMLElement;
      const tag = element.tagName.toLowerCase();
      const input = element as HTMLInputElement;
      const id = element.id;
      const label = id ? document.querySelector(`label[for="${id}"]`)?.textContent?.trim() : "";
      const dataField = element.getAttribute("data-field");
      const derivedName = dataField === "savings-balance" ? "Savings balance" : "";
      const text = element.textContent?.trim() ?? "";
      const sensitive = element.matches('[data-sensitive="true"]') || Boolean(element.closest('[data-sensitive="true"]'));
      const role = element.getAttribute("role") ?? (tag === "input" ? "textbox" : tag === "button" ? "button" : tag === "td" || tag === "th" ? "cell" : "generic");
      const name = element.getAttribute("aria-label") || label || derivedName || text;
      const selector = dataField ? `[data-field="${dataField}"]` : id ? `#${id}` : element.getAttribute("name") ? `${tag}[name="${element.getAttribute("name")}"]` : tag === "button" ? "button[type=submit]" : tag;
      const rect = element.getBoundingClientRect();
      return {
        role,
        name,
        text: sensitive ? "[SENSITIVE]" : text,
        value: sensitive ? "[SENSITIVE]" : input.value ?? "",
        selector,
        sensitive,
        bounds: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    }));
    for (const element of observed) elements.push({ ...element, ref: `e${elements.length}`, framePath });
  }
  return { url: page.url(), screenshotDataUrl: `data:image/png;base64,${screenshot.toString("base64")}`, elements };
}

async function getFramePath(frame: Frame, page: Page): Promise<string[]> {
  if (frame === page.mainFrame()) return [];
  const frameElement = await frame.frameElement();
  const name = await frameElement.getAttribute("name");
  return [name ? `iframe[name=${name}]` : "iframe"];
}

function locatorFromObservation(page: Page, observed: ObservedElement): Locator {
  let scope: Page | ReturnType<Page["frameLocator"]> = page;
  for (const frameSelector of observed.framePath) scope = scope.frameLocator(frameSelector);
  return scope.locator(observed.selector);
}

function targetFromObservation(observed: ObservedElement): TargetRef {
  const strategies: TargetRef["strategies"] = [
    { kind: "structural", value: observed.selector, confidence: observed.selector.startsWith("[data-field") ? 0.99 : 0.78 },
    { kind: "accessibility", value: `${observed.role}:${observed.name}`, confidence: 0.94 },
  ];
  if (!observed.sensitive && observed.text) strategies.push({ kind: "text", value: observed.text, confidence: 0.72 });
  if (observed.role === "textbox" && observed.name) strategies.push({ kind: "label", value: observed.name, confidence: 0.98 });
  strategies.push({ kind: "visual", value: `${observed.role}:${observed.name}`, confidence: 0.45 });
  strategies.push({ kind: "coordinate", value: JSON.stringify(observed.bounds), confidence: 0.15 });
  return {
    surface: "legacy_web",
    framePath: observed.framePath,
    strategies,
    fingerprint: createHash("sha256").update(`${observed.role}|${observed.name}|${observed.selector}`).digest("hex").slice(0, 16),
  };
}

function parameterize(value: string, inputs: Record<string, string | number | boolean>): string {
  if (/^\{\{[a-zA-Z][a-zA-Z0-9_]*\}\}$/.test(value)) return value;
  for (const [name, concrete] of Object.entries(inputs)) {
    if (value === String(concrete)) return `{{${name}}}`;
  }
  throw new Error("Discovery refused to record a concrete input value");
}

function parameterizeGoal(goal: string, inputs: Record<string, string | number | boolean>): string {
  let safeGoal = goal;
  for (const [name, concrete] of Object.entries(inputs)) {
    const value = String(concrete);
    if (value) safeGoal = safeGoal.split(value).join(`{{${name}}}`);
  }
  return safeGoal;
}

function parseDiscoveredOutput(raw: string, parser: "text" | "currency" | "number"): string | number {
  if (parser === "text") return raw;
  const value = Number(raw.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(value)) throw new Error(`Unable to parse ${parser} output`);
  return parser === "currency" ? value.toFixed(2) : value;
}

function buildArtifact(runId: string, model: string, steps: ReplayStep[], trajectory: unknown[]): CapabilityArtifactV1 {
  return CapabilityArtifactSchema.parse({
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
    steps,
    provenance: {
      discoveryRunId: runId,
      model,
      createdAt: new Date().toISOString(),
      observationHash: `sha256:${createHash("sha256").update(JSON.stringify(trajectory)).digest("hex")}`,
    },
  });
}
