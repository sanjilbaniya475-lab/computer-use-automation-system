import express, { type Express, type Request, type Response } from "express";
import { createServer, type Server } from "node:http";
import { HandoffController } from "./handoff.js";

const DEFAULT_RUN_ID = "demo-run";
const DEFAULT_TOKEN = "demo-handoff-token";

export interface ServerOptions {
  port?: number;
  host?: string;
}

export interface RunningServer {
  app: Express;
  server: Server;
  baseUrl: string;
  close: () => Promise<void>;
}

export function createAutomationApp(): Express {
  const app = express();
  const runs = new Map<string, HandoffController>([
    [DEFAULT_RUN_ID, new HandoffController(DEFAULT_RUN_ID, DEFAULT_TOKEN)],
  ]);

  app.disable("x-powered-by");
  app.use(express.json({ limit: "32kb" }));
  app.use((_request, response, next) => {
    response.setHeader("cache-control", "no-store");
    response.setHeader("content-security-policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; frame-src 'self'");
    next();
  });

  app.get("/health", (_request, response) => response.json({ status: "ok" }));
  app.get("/legacy/member", (request, response) => response.type("html").send(legacyShell(normalizeScenario(request.query.scenario))));
  app.get("/legacy/workspace", (request, response) => response.type("html").send(legacyWorkspace(normalizeScenario(request.query.scenario))));
  app.get("/operator", (request, response) => response.type("html").send(operatorConsole(
    stringQuery(request.query.runId, DEFAULT_RUN_ID),
    stringQuery(request.query.token, DEFAULT_TOKEN),
  )));

  app.get("/api/runs/:runId", (request, response) => {
    const run = getRun(runs, request.params.runId, response);
    if (run) response.json(run.snapshot());
  });

  app.post("/api/runs/:runId/request", (request, response) => {
    const run = getRun(runs, request.params.runId, response);
    if (!run) return;
    try {
      run.request({
        reason: String(request.body.reason ?? "automation_stuck"),
        stepId: String(request.body.stepId ?? "unknown"),
        ...(request.body.evidencePath ? { evidencePath: String(request.body.evidencePath) } : {}),
      });
      response.json(run.snapshot());
    } catch (error) {
      response.status(409).json({ error: errorMessage(error) });
    }
  });

  app.post("/api/runs/:runId/claim", (request, response) => {
    transitionRun(runs, request, response, (run) => run.claim(
      String(request.body.token ?? ""),
      String(request.body.operator ?? "local-operator"),
    ));
  });

  app.post("/api/runs/:runId/human-action", (request, response) => {
    transitionRun(runs, request, response, (run) => run.recordHumanAction(
      String(request.body.token ?? ""),
      {
        kind: request.body.kind === "input" || request.body.kind === "navigate" ? request.body.kind : "click",
        target: String(request.body.target ?? "unknown"),
      },
    ));
  });

  app.post("/api/runs/:runId/resume", (request, response) => {
    transitionRun(runs, request, response, (run) => run.resume(String(request.body.token ?? "")));
  });

  app.post("/api/runs/:runId/automation-resumed", (request, response) => {
    transitionRun(runs, request, response, (run) => run.automationResumed());
  });

  return app;
}

export async function startAutomationServer(options: ServerOptions = {}): Promise<RunningServer> {
  const app = createAutomationApp();
  const server = createServer(app);
  const port = options.port ?? 4173;
  const host = options.host ?? "127.0.0.1";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to resolve automation server address");
  const baseUrl = `http://${host}:${address.port}`;
  return {
    app,
    server,
    baseUrl,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  };
}

function getRun(runs: Map<string, HandoffController>, runId: string | undefined, response: Response): HandoffController | undefined {
  const run = runs.get(runId ?? "");
  if (!run) response.status(404).json({ error: "Run not found" });
  return run;
}

function transitionRun(
  runs: Map<string, HandoffController>,
  request: Request,
  response: Response,
  transition: (run: HandoffController) => void,
): void {
  const runId = Array.isArray(request.params.runId) ? request.params.runId[0] : request.params.runId;
  const run = getRun(runs, runId, response);
  if (!run) return;
  try {
    transition(run);
    response.json(run.snapshot());
  } catch (error) {
    const message = errorMessage(error);
    response.status(message.toLowerCase().includes("token") ? 403 : 409).json({ error: message });
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}

function stringQuery(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback;
}

type Scenario = "happy" | "transient" | "session_expired" | "permission_denied" | "unexpected_dialog" | "timeout" | "system_error";

function normalizeScenario(value: unknown): Scenario {
  const candidate = typeof value === "string" ? value : "happy";
  const allowed: Scenario[] = ["happy", "transient", "session_expired", "permission_denied", "unexpected_dialog", "timeout", "system_error"];
  return allowed.includes(candidate as Scenario) ? candidate as Scenario : "happy";
}

function legacyShell(scenario: Scenario): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>CoreServ 2000 - Member Services</title>
<style>
  :root{font-family:Tahoma,Verdana,sans-serif;color:#102536;background:#d7dee3}*{box-sizing:border-box}
  body{margin:0;min-height:100vh;background:#d7dee3}.masthead{height:68px;background:#083b55;color:#fff;border-bottom:5px solid #c3922e;padding:10px 18px;display:flex;align-items:center;justify-content:space-between}
  .brand{font-family:Georgia,serif;font-size:26px;letter-spacing:.03em}.branch{font-size:12px;color:#d6e3ea}.layout{display:grid;grid-template-columns:190px 1fr;min-height:calc(100vh - 68px)}
  nav{padding:15px 10px;background:#e8ecef;border-right:1px solid #8a9aa4}nav h2{font-size:12px;text-transform:uppercase;color:#536773;margin:0 8px 10px}nav a{display:block;color:#173d51;padding:9px;border:1px solid transparent;text-decoration:none;font-size:13px}nav a[aria-current]{background:#fff;border-color:#91a4af;font-weight:bold}
  main{padding:14px}iframe{width:100%;height:calc(100vh - 98px);border:1px solid #667b87;background:#fff}
</style></head><body>
<header class="masthead"><div class="brand">CoreServ 2000</div><div class="branch">INTERFACE COMMUNITY CREDIT UNION · Training tenant</div></header>
<div class="layout"><nav aria-label="Member services"><h2>Operations</h2><a href="#" aria-current="page">Member lookup</a><a href="#">Accounts</a><a href="#">Service requests</a><a href="#">Audit inquiry</a></nav>
<main><iframe name="workspace" title="Member lookup workspace" src="/legacy/workspace?scenario=${scenario}"></iframe></main></div>
</body></html>`;
}

function legacyWorkspace(scenario: Scenario): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Member Lookup</title>
<style>
  :root{font-family:Arial,sans-serif;color:#172a35;background:#f9faf9}body{margin:0;padding:18px;font-size:14px}h1{font:700 20px Georgia,serif;color:#163e52;margin:0 0 12px}.panel{border:1px solid #718590;background:#eef2f3}.panel-title{padding:7px 10px;background:#c8d5db;border-bottom:1px solid #718590;font-weight:bold}table{border-collapse:collapse;width:100%}th,td{padding:8px 10px;border:1px solid #aab7bd;text-align:left}th{width:190px;background:#e8edef}input{font:inherit;padding:5px 6px;border:1px solid #536b78;width:220px}button{font:700 13px Arial,sans-serif;padding:6px 14px;border:1px solid #315367;background:#e6ecef;color:#12374a;box-shadow:inset 0 1px #fff}button:focus,input:focus{outline:3px solid #c3922e;outline-offset:1px}.status{margin-top:14px}.error{border-left:5px solid #9e3029;background:#f9e5e3;padding:12px}.notice{border-left:5px solid #b07b18;background:#fff3d3;padding:12px}.success{border-left:5px solid #2d684c;background:#e3f0e8;padding:12px}.sensitive{filter:none}.muted{color:#596d78;font-size:12px}.dialog{position:fixed;inset:0;background:rgba(18,36,47,.38);display:grid;place-items:center}.dialog-card{background:#fff;border:3px double #526a76;width:min(430px,90vw);padding:18px}.hidden{display:none}.loading{display:inline-block;padding:10px;background:#eef2f3;border:1px solid #94a4ac}
</style></head><body>
<h1>Member inquiry</h1><div class="panel"><div class="panel-title">Search criteria</div>
<form name="memberLookup" autocomplete="off"><table><tr><th><label for="member_no">Member number</label></th><td><input id="member_no" name="member_no" inputmode="numeric" maxlength="6" aria-describedby="member-help" data-sensitive="true"> <button type="submit">Find Member</button><div id="member-help" class="muted">Use synthetic training identifiers only.</div></td></tr></table></form></div>
<div id="status" class="status" aria-live="polite"></div><div id="result"></div>
<div id="session-dialog" class="dialog hidden" role="dialog" aria-modal="true" aria-labelledby="dialog-title"><div class="dialog-card"><h2 id="dialog-title">Session expired</h2><p>Your training session needs operator re-authentication.</p><button id="restore-session" type="button">Restore session</button></div></div>
<div id="unexpected-dialog" class="dialog hidden" role="dialog" aria-modal="true" aria-labelledby="unexpected-title"><div class="dialog-card"><h2 id="unexpected-title">Unexpected confirmation</h2><p>The host system returned an unrecognized confirmation state. Automation must stop.</p><button id="dismiss-unexpected" type="button">Dismiss dialog</button></div></div>
<script>
  const scenario=${JSON.stringify(scenario)};let attempts=0;let sessionRestored=false;
  const members={"100234":{name:"Jordan Lee",balance:"$1,245.67",status:"Active"},"100235":{name:"Taylor Morgan",balance:"$42.00",status:"Review"}};
  const form=document.forms.memberLookup,status=document.getElementById("status"),result=document.getElementById("result");
  const render=(id)=>{const member=members[id];if(!member){status.innerHTML='<div class="notice" role="alert"><strong>Member not found.</strong> Verify the identifier and try again.</div>';result.innerHTML="";return}
    status.innerHTML='<div class="success">Member record loaded.</div>';result.innerHTML='<div class="panel"><div class="panel-title">Member detail</div><table aria-label="Member account summary"><tr><th>Member name</th><td data-sensitive="true" class="sensitive">'+member.name+'</td></tr><tr><th>Member status</th><td>'+member.status+'</td></tr><tr><th>Savings balance</th><td data-field="savings-balance" data-sensitive="true" class="sensitive">'+member.balance+'</td></tr></table></div>'};
  form.addEventListener("submit",(event)=>{event.preventDefault();attempts++;status.innerHTML="";result.innerHTML="";const id=form.elements.member_no.value.trim();
    if(!/^\\d{6}$/.test(id)){status.innerHTML='<div class="error" role="alert">Validation error: enter a six-digit member number.</div>';return}
    if(scenario==="permission_denied"){status.innerHTML='<div class="error" role="alert">Permission denied: balance inquiry role is required.</div>';return}
    if(scenario==="system_error"){status.innerHTML='<div class="error" role="alert">Host application error E-503. Contact application support.</div>';return}
    if(scenario==="timeout"){status.innerHTML='<span class="loading" role="status">Loading member record…</span>';return}
    if(scenario==="session_expired"&&!sessionRestored){document.getElementById("session-dialog").classList.remove("hidden");return}
    if(scenario==="unexpected_dialog"){document.getElementById("unexpected-dialog").classList.remove("hidden");return}
    if(scenario==="transient"&&attempts===1){status.innerHTML='<span class="loading" role="status">Temporary host delay. Retrying is safe…</span>';setTimeout(()=>render(id),650);return}
    render(id)});
  document.getElementById("restore-session").addEventListener("click",()=>{sessionRestored=true;document.getElementById("session-dialog").classList.add("hidden");status.innerHTML='<div class="success">Session restored by operator. Automation may resume.</div>'});
  document.getElementById("dismiss-unexpected").addEventListener("click",()=>document.getElementById("unexpected-dialog").classList.add("hidden"));
</script></body></html>`;
}

function operatorConsole(runId: string, token: string): string {
  const safeRunId = encodeURIComponent(runId);
  const safeToken = jsonForInlineScript(token);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Operator Handoff</title>
<style>
  :root{font-family:Inter,ui-sans-serif,system-ui,sans-serif;color:#16252c;background:#eef1f0;--ink:#16252c;--muted:#64747a;--navy:#123f4b;--gold:#c08a2d;--surface:#fff;--line:#cbd3d1}*{box-sizing:border-box}body{margin:0;min-height:100vh}.topbar{background:var(--navy);color:#fff;padding:18px 24px;border-bottom:4px solid var(--gold)}.topbar strong{font-family:Georgia,serif;font-size:20px}.topbar span{display:block;color:#c6d8dc;font-size:12px;margin-top:3px}.shell{max-width:1040px;margin:0 auto;padding:32px 20px;display:grid;grid-template-columns:minmax(0,1.4fr) minmax(260px,.6fr);gap:20px}.card{background:var(--surface);border:1px solid var(--line);padding:24px}.eyebrow{text-transform:uppercase;letter-spacing:.12em;color:#66787e;font-weight:700;font-size:11px}h1{font:700 30px Georgia,serif;margin:8px 0 10px;color:var(--ink)}p{color:var(--muted);line-height:1.55}.state{display:flex;align-items:center;gap:10px;padding:12px;border:1px solid #d8c69f;background:#fff8e9;font-weight:700}.dot{width:10px;height:10px;background:var(--gold);border-radius:50%}.actions{display:flex;flex-wrap:wrap;gap:10px;margin-top:20px}button{border:1px solid var(--navy);background:var(--navy);color:#fff;padding:10px 14px;font:700 14px inherit}button.secondary{background:#fff;color:var(--navy)}button:focus{outline:3px solid #dfad50;outline-offset:2px}dl{display:grid;grid-template-columns:110px 1fr;gap:10px;margin:20px 0 0}dt{font-size:12px;color:var(--muted)}dd{margin:0;font-weight:650;overflow-wrap:anywhere}.timeline{padding:0;list-style:none}.timeline li{padding:12px 0;border-bottom:1px solid var(--line);font-size:13px}.timeline strong{display:block;margin-bottom:3px}@media(max-width:720px){.shell{grid-template-columns:1fr;padding:16px}.card{padding:18px}}
</style></head><body><header class="topbar"><strong>Control Transfer Desk</strong><span>Local operator surface · same-session handoff</span></header><main class="shell">
<section class="card"><div class="eyebrow">Intervention request</div><h1>Human intervention</h1><p>Automation has paused. Claim the control lease, resolve the state in the existing target tab, then return control to the runner.</p><div class="state" role="status" aria-live="polite"><span class="dot"></span><span id="state">Loading run state…</span></div><dl><dt>Run</dt><dd>${escapeHtml(runId)}</dd><dt>Reason</dt><dd id="reason">—</dd><dt>Blocked step</dt><dd id="step">—</dd><dt>Operator</dt><dd id="operator">Unclaimed</dd></dl><div class="actions"><button id="claim" type="button">Claim control</button><button id="resume" class="secondary" type="button">Return control</button></div><p id="message" role="alert"></p></section>
<aside class="card"><div class="eyebrow">Audit trail</div><h2>Session events</h2><ul id="events" class="timeline"><li><strong>Operator console opened</strong>The target browser context remains intact.</li></ul></aside></main>
<script>
  const runId=${JSON.stringify(safeRunId)},token=${safeToken};const state=document.getElementById("state"),message=document.getElementById("message");
  async function api(path,body){const response=await fetch('/api/runs/'+runId+path,{method:body?'POST':'GET',headers:{'content-type':'application/json'},body:body?JSON.stringify(body):undefined});const data=await response.json();if(!response.ok)throw new Error(data.error||'Request failed');return data}
  function render(data){state.textContent=data.state;document.getElementById("reason").textContent=data.request?.reason||'—';document.getElementById("step").textContent=data.request?.stepId||'—';document.getElementById("operator").textContent=data.operator||'Unclaimed';document.getElementById("events").innerHTML=(data.humanActions||[]).map(action=>'<li><strong>'+action.kind+'</strong>'+action.target+'</li>').join('')||'<li><strong>No manual actions yet</strong>Events appear here while the human lease is active.</li>'}
  async function refresh(){try{render(await api('',null))}catch(error){message.textContent=error.message}}
  document.getElementById("claim").addEventListener("click",async()=>{try{render(await api('/claim',{token,operator:'local-reviewer'}));message.textContent='Control lease claimed. Use the existing target tab.'}catch(error){message.textContent=error.message}});
  document.getElementById("resume").addEventListener("click",async()=>{try{render(await api('/resume',{token}));message.textContent='Control returned. Automation can resume.'}catch(error){message.textContent=error.message}});refresh();setInterval(refresh,1500);
</script></body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" })[character] ?? character);
}

function jsonForInlineScript(value: string): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
