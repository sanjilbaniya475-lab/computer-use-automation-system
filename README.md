# Computer-Use Automation System

A focused vertical slice of a record-once, replay-many automation system for legacy financial software. An LLM discovers a live UI flow, the recorder converts that run into a typed capability artifact, and the replay engine executes the artifact without a model in the decision loop.

The included target is a synthetic, local banking application. It deliberately uses nested frames, table layouts, and mixed-quality semantics while exposing validation, not-found, permission, timeout, session-expiry, transient-delay, dialog, and host-error states.

## What works

- OpenAI-driven observe → decide → act discovery using screenshots plus normalized accessibility observations.
- A versioned `CapabilityArtifactV1` with typed inputs, outputs, outcomes, ranked locator bundles, policy metadata, provenance, and a checkpoint.
- Deterministic Playwright replay with no model dependency.
- Explicit separation of success, business outcomes, recoverable conditions, and hard failures.
- Origin/route/action allowlists, risky-action approval gates, log redaction, and masked screenshots.
- Same-browser-context human handoff with an exclusive control lease, operator surface, captured human actions, and resume.
- Actual offline browser evidence plus a command for generating the mandatory genuine OpenAI discovery evidence.

## Requirements

- Node.js 22+
- An OpenAI API key for genuine discovery only
- macOS, Linux, or Windows with a Playwright-supported Chromium runtime

## Setup

```bash
npm install
npx playwright install chromium
cp .env.example .env
```

For a genuine discovery run, edit `.env`:

```dotenv
OPENAI_API_KEY=your-key-here
OPENAI_MODEL=gpt-5.6-sol
HEADLESS=false
AUTOMATION_PORT=4173
```

`.env` is ignored. Secrets, concrete member identifiers, balances, bearer tokens, and API keys are redacted from logs. Sensitive controls are masked in screenshots before observations are sent to the model or saved as evidence.

## Demo path

Run a genuine OpenAI discovery against the live local UI:

```bash
npm run demo:discover -- --goal "Look up member 100234 and return the savings balance" --input memberId=100234
```

Replay the saved artifact without any model call:

```bash
npm run demo:replay -- --artifact evidence/artifact.json --input memberId=100234
```

Exercise the legitimate not-found business outcome:

```bash
npm run demo:replay -- --artifact evidence/artifact.json --input memberId=999999
```

Exercise explicit failure and recovery classes:

```bash
npm run demo:replay -- --artifact evidence/artifact.json --input memberId=100234 --scenario transient
npm run demo:replay -- --artifact evidence/artifact.json --input memberId=100234 --scenario permission_denied
```

Run the same-session human handoff in a headed browser:

```bash
npm run demo:handoff -- --headed
```

The runner pauses on session expiry and opens an operator tab. Claim control, switch to the existing CoreServ tab, restore the session, return to the operator tab, and select **Return control**. Automation then resumes on that same page and browser context.

## Run without live services

No external database, queue, or target site is required. The offline provider still drives the actual rendered browser surface; only the decision provider is deterministic:

```bash
npm run demo:fixture -- --input memberId=100234 --headless
npm run evidence:fixture
```

Offline fixture evidence is explicitly labeled and is not presented as the assignment's required genuine LLM run.

## Architecture

```mermaid
flowchart LR
  Goal["Goal + typed inputs"] --> Discovery["Discovery runner"]
  Observe["Screenshot + accessibility refs"] --> Discovery
  Discovery --> Model["OpenAI Responses API"]
  Model --> SafeAction["Policy-checked action"]
  SafeAction --> Surface["Surface adapter / Playwright"]
  Surface --> Observe
  Discovery --> Artifact["CapabilityArtifactV1"]
  Artifact --> Replay["Deterministic replay"]
  Replay --> Surface
  Replay --> Result["Success / business outcome / failure"]
  Replay --> Handoff["Human control lease"]
  Handoff --> Surface
```

The seam is the `TargetRef`: it describes a control using surface-neutral strategies plus a frame path and fingerprint. The web adapter currently resolves accessibility, label, text, and structural strategies. Visual and coordinate strategies are recorded as low-confidence discovery evidence but are never used as unattended replay fallbacks.

## Artifact and result contracts

`CapabilityArtifactV1` includes:

- Capability identity, semantic version, approval state, and vendor/product/variant compatibility.
- Typed `inputs`, `outputs`, and declared business `outcomes`.
- Ordered typed steps: `navigate`, `click`, `fill`, `press`, `extract`, `wait`, and `checkpoint`.
- Ranked locator strategies and a required final checkpoint.
- Policy reference and discovery provenance without the raw model transcript.

Replay returns one of:

- `success` with declared outputs.
- `business_outcome` with a code such as `member_not_found`.
- `failure` with kind, blocked step, expected state, observed state, retry history, and evidence paths.

## Verification

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

The suite covers schema validation, parameterization, policy enforcement, redaction, locator ranking, deterministic extraction, not-found handling, transient loading, permission denial, and same-session human handoff.

## Evidence

See [`evidence/README.md`](evidence/README.md). `npm run evidence:fixture` creates actual browser-run evidence for offline discovery, successful replay, not-found, transient recovery, permission failure, and handoff. A genuine run must be generated with `npm run demo:discover` after `OPENAI_API_KEY` is configured.

## Troubleshooting

- `OPENAI_API_KEY is required`: add the key to ignored `.env`, or use `demo:fixture` for offline verification.
- Port `4173` is busy: set `AUTOMATION_PORT` in `.env`; for a saved artifact, the CLI rewrites only the local entry URL at invocation time.
- Chromium is missing: run `npx playwright install chromium`.
- The headed handoff appears idle: claim control in the operator tab, restore the session in the target tab, then return control in the operator tab.
- A replay fails at a locator: inspect the returned `failure.stepId`, `expected`, `observed`, JSONL log, and masked screenshot.

Design trade-offs and scale considerations are documented in [`REPORT.md`](REPORT.md).
