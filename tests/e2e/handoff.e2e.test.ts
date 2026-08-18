import { chromium } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAutomationServer, type RunningServer } from "../../src/server.js";

describe("same-session human handoff", () => {
  let running: RunningServer;

  beforeAll(async () => {
    running = await startAutomationServer({ port: 4174 });
  });

  afterAll(async () => {
    await running.close();
  });

  it("pauses, cedes the existing page to a human, and resumes", async () => {
    const browser = await chromium.launch({ headless: true });
    const context = await browser.newContext();
    const target = await context.newPage();
    await target.goto(`${running.baseUrl}/legacy/member?scenario=session_expired`);
    const workspace = target.frameLocator('iframe[name="workspace"]');
    await workspace.getByLabel("Member number").fill("100234");
    await workspace.getByRole("button", { name: "Find Member" }).click();
    await expect(workspace.getByRole("dialog", { name: "Session expired" }).isVisible()).resolves.toBe(true);

    await fetch(`${running.baseUrl}/api/runs/demo-run/request`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "session_expired", stepId: "search-member" }),
    });
    await fetch(`${running.baseUrl}/api/runs/demo-run/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "demo-handoff-token", operator: "local-reviewer" }),
    });

    await workspace.getByRole("button", { name: "Restore session" }).click();
    await fetch(`${running.baseUrl}/api/runs/demo-run/human-action`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "demo-handoff-token", kind: "click", target: "Restore session" }),
    });
    await fetch(`${running.baseUrl}/api/runs/demo-run/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "demo-handoff-token" }),
    });
    await fetch(`${running.baseUrl}/api/runs/demo-run/automation-resumed`, { method: "POST" });

    await workspace.getByRole("button", { name: "Find Member" }).click();
    await expect(workspace.getByText("Member record loaded.").isVisible()).resolves.toBe(true);
    const state = await (await fetch(`${running.baseUrl}/api/runs/demo-run`)).json();
    expect(state.state).toBe("AUTOMATION_ACTIVE");
    expect(state.humanActions).toHaveLength(1);
    await browser.close();
  }, 15_000);
});
