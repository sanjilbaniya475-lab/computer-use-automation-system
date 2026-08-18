# 1. Architecture

The system is intentionally a single Node.js process around three seams: a decision provider, a surface adapter, and an execution contract. The discovery runner owns the observe → decide → act loop. Its web surface adapter launches Playwright, captures a masked screenshot, enumerates controls from each frame, assigns ephemeral references, and normalizes role, name, frame path, selector, and bounds. The OpenAI provider receives that sanitized observation and returns one strict action. The runner resolves that action locally, checks policy, executes it, and records a reusable step. Concrete input values never need to enter the prompt: the model selects `{{memberId}}`, and interpolation happens at the action boundary.

The recorder emits `CapabilityArtifactV1`, not a transcript. This is an important boundary: prompts and model commentary are discovery implementation details; the artifact is the production capability contract. The deterministic replay engine consumes only the artifact, invocation inputs, and a policy. It has no model-client argument or import. Evidence is written as redacted JSONL with masked screenshots.

The local CoreServ 2000 target is deliberately awkward: a framed workspace, table-driven layout, sparse semantic metadata, and no test IDs. It is still controlled enough to inject validation errors, a not-found result, permission denial, session expiry, transient loading, an unexpected dialog, a timeout, and a host error. This avoids third-party terms-of-service risk and makes exceptional states reproducible.

The main trade-off is process scope. An in-memory run registry and local operator console are simpler and make same-session ownership easy to demonstrate. Production would externalize durable run metadata and scheduling, but the live browser worker and its lease would still remain co-located because a browser context cannot be freely moved between workers.

# 2. Artifact schema

The artifact is both human-reviewable JSON and an agent-invocable contract. It contains capability identity, semantic version, approval state, vendor/product/variant compatibility, typed inputs and outputs, declared business outcomes, a policy reference, ordered steps, and provenance. It must end in a checkpoint.

Steps are a discriminated union: navigation, click, fill, press, extract, wait, and checkpoint. A fill value can reference a typed invocation parameter. An extract step names its output and parser. Every step carries a timeout, bounded retry count, and risk class.

Controls are represented by `TargetRef`, not a browser-only CSS selector. A target has a surface kind, a frame path, a fingerprint, and ranked strategies. Discovery records accessibility, label, text, structural, visual-anchor, and coordinate candidates. Replay currently enables semantic and structural strategies. Visual and coordinate candidates are deliberately low-confidence and are not permitted for unattended replay; they preserve useful evidence for a future visual adapter without making today's execution unsafe.

The vendor/product/variant block allows a base artifact to be shared by tenants using the same product. A future approved override can replace only a locator bundle or route pattern for a named variant while retaining the contract and flow version. Provenance includes the discovery run, model, creation time, and a hash of sanitized observations, but never the raw transcript or concrete member data.

# 3. Determinism & error handling

Replay sorts locator candidates by recorded confidence, requires exactly one visible match, and does not ask a model to recover. Each action is checked against the allowlist immediately before execution. Inputs are interpolated locally. Extractors perform explicit parsing, and the final checkpoint proves that the expected UI state was reached.

Runtime results are classified into three top-level contracts. `success` contains outputs. `business_outcome` represents a legitimate answer such as `member_not_found`; it is not a thrown application failure. `failure` includes the failure kind, blocked step, expectation, observation, retry history, and evidence paths.

Known transient loading is recoverable through bounded waiting and per-step retries. Validation errors, permission denial, session expiry, unexpected dialogs, host errors, timeouts, locator failures, checkpoint failures, and policy denials have distinct failure kinds. The engine stops rather than clicking through an unknown dialog. A masked screenshot is captured on hard failure. Drift is secondary in this environment, but locator fingerprints and failed-strategy evidence provide the inputs for version/variant analysis.

# 4. Heterogeneity & multi-tenant

`TargetRef` is the seam between recorded intent and a surface-specific perception/action implementation. The current web adapter resolves frames and Playwright locators. A legacy-web adapter could add OCR, visual anchors, and frame/window discovery while preserving the same step contract. A desktop adapter could map accessibility strategies to UI Automation on Windows or AX APIs on macOS and map click/fill/press to OS-level actions. The artifact therefore says which control is intended, while the adapter decides how that description is perceived and acted upon.

For multi-tenant reuse, artifacts should be keyed by vendor product and compatible version range, with a reviewed base capability and narrow tenant/variant overrides. Tenant-specific origins, routes, branding text, frame names, and locator substitutions belong in configuration or override layers, not duplicated artifacts. Replay telemetry can aggregate locator success and checkpoint outcomes by product version and variant. A rising fallback rate signals drift before complete failure; incompatible drift creates a new artifact version rather than silently weakening locator policy.

The local artifact already demonstrates the required shape: product metadata is separate from the target origin, parameter values are separate from the flow, and locator strategies are ranked rather than hard-coded into procedural code.

# 5. Escalation & handoff

The control lease is a small explicit state machine: `AUTOMATION_ACTIVE → HUMAN_REQUESTED → HUMAN_ACTIVE → RESUMING → AUTOMATION_ACTIVE`. Invalid transitions fail closed. An intervention request carries the run, blocked step, reason, and optional evidence path. A token-protected claim endpoint records the operator; only the holder may return control.

The demo launches the operator surface and target in the same Playwright browser context. Automation stops issuing actions while the human lease is active. The person uses the existing target tab, so cookies, history, form state, and dialogs remain intact. Clicks made during the human lease are posted to the run audit trail. After the operator signals resume, the runner reacquires the lease and continues on the same page. The end-to-end test injects session expiry, restores the session manually, returns control, and completes the original lookup without creating a fresh session.

A production operator console would add authenticated queues, streaming video/control, durable leases with heartbeats, and supervisor roles. Those are scaling concerns; the essential pause/cede/resume seam and ownership invariant are real here.

# 6. Safety

Policy is explicit and checked at the action boundary. It restricts origins, route prefixes, and action types. Every recorded step is classified as safe, risky, or irreversible. Risky and irreversible actions require human approval by default. The sample capability is read-only and reversible.

The recorder stores parameter placeholders instead of concrete values. Logs redact six-digit member identifiers, currency values, bearer tokens, and API-key patterns. Screenshots mask elements marked sensitive before they are saved or transmitted to OpenAI. The model receives input names, not invocation values; local interpolation performs the actual fill. Raw model reasoning is neither requested nor stored—only a short operational reason for each action is logged.

The limitations are deliberate and documented. Pattern redaction is not a substitute for institutional data-loss prevention, and the local target can label sensitive regions more reliably than an unknown legacy app. Production should combine accessibility/vision classification, institution-specific PII policies, encrypted ephemeral storage, strict retention, audited operator access, and provider data controls.

# 7. Cuts

I did not build distributed queues, a persistent database, real-time video co-browsing, tenant administration, desktop automation, or automatic artifact promotion. The artifact includes an approval state, but promotion remains a review decision. Visual and coordinate locators are recorded but disabled for unattended replay. Recovery does not invoke a model because the assignment's production path should be deterministic and policy-auditable.

The next work would be: add an authenticated durable operator queue; implement a visual/accessibility desktop adapter; introduce signed tenant override bundles; run repeated replay stability scoring before approval; add encrypted evidence retention; and gate production invocation on an approved artifact digest. Before submission, a genuine OpenAI discovery must be run with the applicant's API key so `/evidence/` contains model-backed discovery evidence in addition to the clearly labeled offline fixture evidence.
