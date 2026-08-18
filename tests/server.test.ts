import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAutomationApp } from "../src/server.js";

describe("local automation surfaces", () => {
  let server: ReturnType<ReturnType<typeof createAutomationApp>["listen"]>;
  let baseUrl: string;

  beforeEach(async () => {
    const app = createAutomationApp();
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  });

  it("serves an intentionally legacy nested-frame member lookup surface", async () => {
    const shell = await (await fetch(`${baseUrl}/legacy/member`)).text();
    const workspace = await (await fetch(`${baseUrl}/legacy/workspace`)).text();

    expect(shell).toContain('iframe name="workspace"');
    expect(workspace).toContain('name="memberLookup"');
    expect(workspace).toContain('name="member_no"');
    expect(workspace).not.toContain("data-testid");
  });

  it("serves an accessible operator console", async () => {
    const operator = await (await fetch(`${baseUrl}/operator?runId=demo-run&token=demo-handoff-token`)).text();

    expect(operator).toContain("Human intervention");
    expect(operator).toContain("Claim control");
    expect(operator).toContain("Return control");
  });

  it("enforces the handoff lease through token-protected endpoints", async () => {
    await fetch(`${baseUrl}/api/runs/demo-run/request`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "session_expired", stepId: "search-member" }),
    });

    const denied = await fetch(`${baseUrl}/api/runs/demo-run/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "wrong", operator: "reviewer@example.test" }),
    });
    expect(denied.status).toBe(403);

    const claimed = await fetch(`${baseUrl}/api/runs/demo-run/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "demo-handoff-token", operator: "reviewer@example.test" }),
    });
    expect((await claimed.json()).state).toBe("HUMAN_ACTIVE");
  });
});
