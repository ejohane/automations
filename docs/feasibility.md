# Feasibility spike

## Outcome

The initial backend remains viable as a **CLI-backed adapter**.

## What was verified

1. `copilot --prompt` works in non-interactive mode and exits with a meaningful exit status.
2. the CLI can read repo-local files when the working directory is explicitly allowed
3. `--agent` exists as a first-class selection surface
4. JSONL capture is available through `--output-format json`
5. unattended execution can avoid approval prompts with the allow-all flags

## Constraints carried into the implementation

- skills are not exposed as a dedicated CLI flag, so the scheduler injects them into the rendered prompt
- the SDK path should remain optional until a stable unattended interface is confirmed
- the unattended runner should keep deterministic guardrails in local code rather than expecting the model to enforce them
