export type RunStatus = "success" | "business_outcome" | "failure";
export type FailureKind =
  | "validation_error"
  | "permission_denied"
  | "session_expired"
  | "unexpected_dialog"
  | "surface_error"
  | "timeout"
  | "locator_not_found"
  | "checkpoint_failed"
  | "policy_denied";

export interface StepExecution {
  stepId: string;
  status: "completed" | "recovered";
  attempts: number;
  durationMs: number;
}

export interface RunFailure {
  kind: FailureKind;
  stepId: string;
  expected: string;
  observed: string;
  evidencePaths: string[];
}

export interface ExecutionResult {
  runId: string;
  capabilityId: string;
  status: RunStatus;
  outputs: Record<string, string | number | boolean>;
  executedSteps: StepExecution[];
  startedAt: string;
  finishedAt: string;
  evidenceDir: string;
  outcomeCode?: string;
  failure?: RunFailure;
}
