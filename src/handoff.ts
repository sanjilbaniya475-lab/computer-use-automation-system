export type ControlState = "AUTOMATION_ACTIVE" | "HUMAN_REQUESTED" | "HUMAN_ACTIVE" | "RESUMING";

export interface InterventionRequest {
  reason: string;
  stepId: string;
  evidencePath?: string;
}

export interface HumanAction {
  kind: "click" | "input" | "navigate";
  target: string;
  at?: string;
}

export interface HandoffSnapshot {
  runId: string;
  state: ControlState;
  request?: InterventionRequest;
  operator?: string;
  humanActions: HumanAction[];
}

export class HandoffController {
  private state: ControlState = "AUTOMATION_ACTIVE";
  private requestContext?: InterventionRequest;
  private operator?: string;
  private readonly humanActions: HumanAction[] = [];

  constructor(private readonly runId: string, private readonly token: string) {}

  request(request: InterventionRequest): void {
    this.expectState("AUTOMATION_ACTIVE");
    this.requestContext = request;
    this.state = "HUMAN_REQUESTED";
  }

  claim(token: string, operator: string): void {
    this.verifyToken(token);
    this.expectState("HUMAN_REQUESTED");
    this.operator = operator;
    this.state = "HUMAN_ACTIVE";
  }

  recordHumanAction(token: string, action: HumanAction): void {
    this.verifyToken(token);
    this.expectState("HUMAN_ACTIVE");
    this.humanActions.push({ ...action, at: action.at ?? new Date().toISOString() });
  }

  resume(token: string): void {
    this.verifyToken(token);
    this.expectState("HUMAN_ACTIVE");
    this.state = "RESUMING";
  }

  automationResumed(): void {
    this.expectState("RESUMING");
    this.state = "AUTOMATION_ACTIVE";
  }

  snapshot(): HandoffSnapshot {
    return {
      runId: this.runId,
      state: this.state,
      ...(this.requestContext ? { request: { ...this.requestContext } } : {}),
      ...(this.operator ? { operator: this.operator } : {}),
      humanActions: this.humanActions.map((action) => ({ ...action })),
    };
  }

  private verifyToken(token: string): void {
    if (token !== this.token) throw new Error("Invalid handoff token");
  }

  private expectState(expected: ControlState): void {
    if (this.state !== expected) throw new Error(`Invalid control transition: expected ${expected}, observed ${this.state}`);
  }
}
