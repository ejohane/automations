# Operations

## Install

```bash
npm install
npm run build
```

## Commands

```bash
# Validate config and environment/path requirements
npx tsx src/cli/index.ts validate-config --config examples/automations.config.yaml

# Show next due times
npx tsx src/cli/index.ts list --config examples/automations.config.yaml

# Run one job immediately
npx tsx src/cli/index.ts run repo-health-check --config examples/automations.config.yaml

# Evaluate schedules and run any due jobs once
npx tsx src/cli/index.ts run-due --config examples/automations.config.yaml

# Inspect history
npx tsx src/cli/index.ts history repo-health-check --config examples/automations.config.yaml

# Retry a stored run snapshot
npx tsx src/cli/index.ts retry <run-id> --config examples/automations.config.yaml
```

## Dry runs

Use `--dry-run` with `run` or `run-due` to validate schedules, config loading, lock behavior, and workspace preparation without invoking hooks or Copilot.

## Cron setup

Run due-job evaluation every minute:

```cron
* * * * * cd /path/to/repo && /usr/bin/env node dist/src/cli/index.js run-due --config /path/to/repo/automations.config.yaml >> /path/to/repo/.scheduler/cron.log 2>&1
```

## Artifacts and state

- SQLite database: `.scheduler/state.db`
- per-run workspaces: `.scheduler/workspaces/<run-id>/workspace`
- per-run artifacts: `.scheduler/artifacts/<run-id>`
- summary artifact: `.scheduler/artifacts/<run-id>/summary.json`

## Notifications

Supported sinks:

1. `local-summary` records notification metadata in SQLite.
2. `webhook` posts JSON to a URL supplied through an environment variable.
3. `script` runs a command with `RUN_ID`, `JOB_ID`, `RUN_STATUS`, and `SUMMARY_ARTIFACT_PATH` in the environment.

## Smoke testing the real CLI backend

The repo includes an opt-in real Copilot smoke test:

```bash
COPILOT_SCHEDULER_RUN_REAL_CLI_SMOKE=1 npm run test:smoke
```

That test intentionally stays out of the default suite so local development does not require a live Copilot session.
