# Evidence

This directory contains actual browser executions against the local synthetic CoreServ 2000 surface.

- `artifact.json`: saved parameterized capability.
- `fixture-discovery/`: screenshots and redacted JSONL from an actual browser discovery driven by the deterministic offline decision fixture.
- `replay/`: redacted JSONL and masked failure screenshots from deterministic replay runs.
- `replay-success.json`: sanitized success result.
- `replay-not-found.json`: legitimate `member_not_found` business outcome.
- `replay-transient.json`: bounded recovery from a known delay.
- `replay-permission-denied.json`: hard permission failure with screenshot evidence.
- `handoff.json` and `handoff-operator.png`: same-session lease transition and operator audit evidence.
- `manifest.json`: run identifiers, classifications, and evidence provenance.

The fixture discovery is intentionally labeled and is not claimed as a genuine LLM run. To meet the mandatory submission requirement, configure `OPENAI_API_KEY` in ignored `.env` and run:

```bash
npm run demo:discover -- --goal "Look up member 100234 and return the savings balance" --input memberId=100234
```

That writes the live run under `evidence/live-discovery/` and refreshes `evidence/artifact.json` with the model-discovered capability.
