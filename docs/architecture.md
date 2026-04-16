# Architecture

The scheduler is a **run-once CLI** intended to be invoked by cron or another external scheduler. It keeps deterministic orchestration in local code and treats Copilot execution as an adapter behind a stable interface.

## Module boundaries

```text
src/
  cli/            Commander-based operational commands
  config/         YAML loading, zod validation, path/env resolution
  scheduler/      Schedule evaluation and orchestration flow
  state/          SQLite persistence for locks, runs, snapshots, artifacts
  workspace/      Isolated git worktree or filesystem copy preparation
  copilot/        Adapter contract plus CLI/mock/SDK-placeholder backends
  hooks/          Deterministic pre/validate/post command execution
  notifications/  Local summary, webhook, and script sinks
  utils/          Shared process execution helpers
  types/          Shared runtime types
```

## Execution flow

1. Load and validate `automations.config.yaml`.
2. Select a job directly or compute due jobs from cron state plus SQLite `job_state`.
3. Acquire a per-job lock when the concurrency policy is `forbid`.
4. Persist a config snapshot and run record before any workspace mutation.
5. Prepare an isolated workspace by using a git worktree when possible, otherwise a recursive copy.
6. Execute `pre` hooks with bounded timeouts and captured logs.
7. Render the Copilot prompt, injecting requested skills into the prompt body.
8. Run the configured adapter (`mock`, `cli`, or feature-flagged `sdk` placeholder).
9. Execute `validate` and `post` hooks.
10. Persist summary, diff, patch, notification, and step artifacts.
11. Release the lock and clean up expired workspaces/artifacts according to retention.

## Safety defaults

- strict YAML schema validation
- trusted-path enforcement for job working directories
- explicit timeouts for hooks and job runs
- per-job concurrency policy
- config snapshots for deterministic retries
- isolated per-run workspaces
- dry-run support for command and schedule validation

## Copilot backend notes

- **v1 backend:** the real `copilot` CLI in non-interactive `--prompt` mode
- **agent selection:** passed through with `--agent`
- **skills:** injected into the rendered prompt because there is no dedicated CLI skill flag
- **structured output:** captured through `--output-format json`
- **SDK backend:** intentionally left behind a feature flag until a stable headless SDK path is proven
