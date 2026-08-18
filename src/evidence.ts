import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { redactRecord } from "./policy.js";

export interface EvidenceEvent {
  at?: string;
  runId: string;
  type: string;
  stepId?: string;
  detail: unknown;
}

export class EvidenceWriter {
  readonly logPath: string;

  constructor(readonly directory: string) {
    this.logPath = join(directory, "run.jsonl");
  }

  async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    await writeFile(this.logPath, "", "utf8");
  }

  async event(event: EvidenceEvent): Promise<void> {
    const safe = redactRecord({ ...event, at: event.at ?? new Date().toISOString() });
    await appendFile(this.logPath, `${JSON.stringify(safe)}\n`, "utf8");
  }

  path(filename: string): string {
    return join(this.directory, filename);
  }
}
