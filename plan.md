# Copilot Scheduler Implementation Plan

## Implementation progress

- **Overall status:** complete
- **Chosen runtime/tooling:** TypeScript on Node.js
- **Chosen Copilot backend for v1:** CLI-backed adapter using `copilot --prompt`
- **Skill strategy:** inject requested skills into the rendered prompt because the CLI exposes no dedicated `--skill` flag
- **Structured capture strategy:** use `--output-format json` when detailed event capture is needed and `--silent` for summary-only flows
- **Latest verified milestone:** Milestone 5 completed

### Progress tracker

| Milestone | Status | Notes |
| --- | --- | --- |
| Milestone 0: feasibility spike | Done | Verified unattended `copilot --prompt` execution, JSONL capture, file access with bounded tools, and direct `--agent` flag availability. |
| Milestone 1: project skeleton | Done | Scaffolded TypeScript project, CLI commands, config validation, logging-friendly structure, SQLite state store, and initial red/green tests. |
| Milestone 2: safe execution path | Done | Added locking, isolated workspaces with copy/worktree fallback, hook execution, timeout handling, artifacts, retention cleanup, and retry behavior. |
| Milestone 3: Copilot integration | Done | Added adapter abstraction, mock backend for tests/examples, CLI-backed backend with JSONL capture, prompt rendering, and skill injection. |
| Milestone 4: scheduling and notifications | Done | Added due-job evaluation, `run-due`, `history`, `retry`, notification sinks, and dry-run support. |
| Milestone 5: hardening | Done | Added example config, architecture/operations/feasibility docs, broader unit/integration coverage, and an opt-in real CLI smoke test. |

### Manual verification notes

1. Verified non-interactive execution with `copilot --prompt` returning the expected response and exit code `0`.
2. Verified file-aware execution by allowing only the `view` tool in a temporary directory and confirming the agent could read a local file and return the expected result.
3. Verified the CLI exposes `--agent` and JSON output support, which is sufficient for a pluggable unattended adapter in v1.
4. Verified the built scheduler CLI can validate config, list due jobs, run a mock job, show history, and dry-run a retry using `examples/automations.config.yaml`.
5. Verified the example mock job completes in an isolated workspace and writes artifacts successfully.
6. Verified the real CLI-backed adapter can complete a headless run through `scheduler run real-copilot-smoke`.
7. Verified TypeScript build and automated test coverage after the final implementation pass.

### Final implementation notes

- The project now includes `src/cli`, `src/config`, `src/scheduler`, `src/state`, `src/workspace`, `src/copilot`, `src/hooks`, `src/notifications`, `src/types`, and `src/utils`.
- The operational CLI now supports `validate-config`, `list`, `run`, `run-due`, `history`, and `retry`.
- The v1 backend uses the Copilot CLI directly, while the SDK backend remains an explicit feature-flagged placeholder.
- The repository now includes operator docs, a feasibility record, an example config, and a default test suite plus opt-in live smoke coverage.

## Problem statement

Build a tool that can be triggered by cron (or another external scheduler) to execute named automation jobs on an interval. Each job should be able to combine Copilot agent behavior (custom agent, skills, prompt) with deterministic scripts before, during, and after the Copilot step. The system must run unattended, preserve auditability, isolate work per run, and keep a clean abstraction boundary so it can start with a CLI-backed integration and later adopt an SDK-backed integration if that proves viable.

## Recommended approach

Design the first version as a **run-once runner invoked by cron**, not a long-lived daemon. Cron should answer **when to run**, while the runner answers **what to run and how to run it safely**.

Key design decisions:

1. **Use jobs as the primary abstraction.** A job owns schedule, repo/workspace, agent, skills, prompt, hooks, notifications, and runtime policy.
2. **Treat Copilot execution as a pluggable adapter.** The initial backend should be a CLI subprocess behind a stable internal interface. If the SDK later proves better for non-interactive execution, it can replace the backend without changing the scheduler.
3. **Keep model-driven work separate from deterministic work.** Copilot should handle reasoning, planning, and code-change tasks; the runner should own locking, workspace preparation, scripts, timeouts, validation, and notifications.
4. **Make unattended execution safe by default.** Every job should have explicit timeouts, lock policy, validation hooks, artifact capture, and a constrained execution surface.
5. **Use SQLite as the local control plane.** It is enough for locks, run history, summaries, and retry support without adding operational complexity.

## Scope

### In scope for v1

- Scheduled execution via cron calling a local runner command
- Config-defined jobs with schedule, agent, skills, prompt, and scripts
- Isolated workspace setup per run
- Run history, artifacts, and summaries
- Concurrency control and retries
- Validation hooks for code-changing jobs
- Notification hooks
- A Copilot execution adapter with a CLI-backed first implementation

### Explicitly out of scope for v1

- A hosted multi-tenant service
- A GUI/dashboard
- Distributed worker coordination across machines
- Arbitrary secret management beyond environment/config indirection
- Complex approval workflows beyond what the chosen Copilot backend supports

## Feasibility gate

Before investing in the full build, validate the minimum headless execution path:

1. A reusable authenticated Copilot session can be used non-interactively.
2. A specific custom agent can be selected programmatically.
3. Specific skills can be forced or strongly hinted through the invocation surface.
4. Output, exit status, and transcripts can be captured reliably.
5. Tool approval prompts can be safely eliminated or bounded enough for unattended execution.

If any of the above cannot be satisfied, narrow the first version to manual triggering or switch the backend strategy before building the rest of the system.

## Proposed architecture

### 1. Runner CLI

The runner should expose a small operational CLI:

- `scheduler run <job-id>`: execute one job immediately
- `scheduler run-due`: evaluate schedules and execute all due jobs once
- `scheduler list`: show configured jobs and next due times
- `scheduler history [job-id]`: inspect recent runs
- `scheduler retry <run-id>`: rerun a stored config snapshot
- `scheduler validate-config`: validate configuration and dependencies without running jobs

Cron should invoke `scheduler run-due` every minute or another small interval.

### 2. Config system

Store automation configuration in a single file such as `automations.config.yaml`.

Each job should support:

- `id`
- `schedule`
- `cwd` or repository target
- `agent`
- `skills`
- `prompt`
- `pre`, `validate`, `post` hooks
- `timeout`
- `concurrency` policy
- output policy (summary-only, patch, branch, PR script, etc.)
- environment variable references
- retry and retention settings

Use a strict schema validator so invalid config fails fast before any execution starts.

### 3. State store

Use SQLite for:

- job metadata
- run history
- per-step status
- lock tracking
- artifact indexing
- config snapshots
- notification records

This provides auditable history and makes retries deterministic because every run can reference the exact config snapshot used at execution time.

### 4. Workspace manager

Each run should execute in an isolated workspace:

- preferred: Git worktree from a clean base branch
- fallback: clone/copy into a temporary working directory

Responsibilities:

- sync/fetch repository state if needed
- create an isolated working directory
- provide the cwd for scripts and Copilot execution
- capture diffs, patches, and logs
- clean up workspaces after retention rules expire

### 5. Copilot adapter

Create an internal interface such as:

```ts
interface CopilotAdapter {
  run(context: RunContext): Promise<CopilotRunResult>;
}
```

The system should support multiple backends behind this interface.

#### V1 backend: CLI-backed adapter

- spawn the Copilot CLI with the selected agent
- inject explicit skill references into the prompt
- capture stdout, stderr, exit code, timing, and any machine-readable output available

#### V2 backend: SDK-backed adapter

- use the SDK once headless execution, permissions, and event handling are proven stable

No scheduler, state, or notification code should depend directly on a specific backend.

### 6. Script runner

Support deterministic hooks at defined phases:

- `pre`: prepare repo, gather context, sync state
- `validate`: test/build/lint/guardrail steps after Copilot runs
- `post`: notify, archive, push branch, or open PR via scripts

Requirements:

- structured log capture
- per-step timeout
- non-zero exit handling with configurable hard/soft failure policy
- controlled environment injection

### 7. Orchestrator

Execution flow:

1. Load and validate config
2. Determine which jobs are due
3. Acquire a lock for each selected job
4. Persist a run record and config snapshot
5. Prepare isolated workspace
6. Execute `pre` hooks
7. Render the final prompt from job config and runtime context
8. Invoke the Copilot adapter
9. Execute `validate` hooks
10. Execute `post` hooks
11. Persist summary, artifacts, and notifications
12. Release locks and clean up

### 8. Notifications and outputs

Start with:

- local structured logs
- JSON run summary artifact
- optional Slack webhook
- optional GitHub script hook for PR/comment workflows

Every notification should carry:

- job id
- run id
- status
- key timestamps
- human summary
- pointers to artifacts/logs/diffs

### 9. Observability

Add:

- structured JSON logging
- a stable run correlation id
- stdout summary for operators
- artifact retention policy
- optional metrics export later if the tool becomes long-lived enough to justify it

## Safety model

The unattended nature of the tool makes operational safety a first-class concern.

Required defaults:

- explicit timeout per job
- explicit concurrency policy per job
- trusted repo/workspace allowlist
- validation hooks for code-mutating jobs
- no secrets stored inline in config
- dry-run mode for schedule/config/prompt checks without Copilot execution
- careful use of skill `allowed-tools` and any pre-approved execution surface

## Suggested project structure

```text
src/
  cli/
  config/
  scheduler/
  state/
  workspace/
  copilot/
  hooks/
  notifications/
  observability/
  types/
examples/
  automations.config.yaml
docs/
  architecture.md
  operations.md
```

If another language/runtime is chosen, preserve the same module boundaries.

## Milestones

### Milestone 0: feasibility spike

- prove a non-interactive Copilot execution path
- document auth/session constraints
- document tool approval constraints
- choose the initial adapter backend

### Milestone 1: project skeleton

- scaffold project
- wire config parsing and validation
- add logging and SQLite store
- implement `validate-config`, `list`, and `run <job>`

### Milestone 2: safe execution path

- locking
- workspace isolation
- hook runner
- timeout handling
- run history and artifacts

### Milestone 3: Copilot integration

- adapter abstraction
- CLI-backed backend
- prompt templating
- skill injection
- transcript/result normalization

### Milestone 4: scheduling and notifications

- `run-due`
- due-job selection
- retry support
- notification sinks
- cron setup documentation

### Milestone 5: hardening

- tests
- fixture/example jobs
- retention/cleanup behavior
- operational docs
- optional SDK backend behind a feature flag

## Testing strategy

### Unit tests

- schedule parsing/evaluation
- config validation
- prompt rendering
- lock behavior
- retry selection

### Integration tests

- temp workspace lifecycle
- fake Copilot adapter
- hook execution ordering
- failure propagation
- artifact creation

### Backend smoke tests

- real CLI-backed execution behind an explicit opt-in flag
- failure cases for timeout, malformed config, and lock contention

### Golden/contract tests

- JSON summaries
- notification payloads
- config snapshot persistence

## Open decisions to confirm

1. Preferred implementation runtime. TypeScript/Node is the current recommendation because it aligns well with CLI orchestration, schema validation, SQLite libraries, and a likely future SDK path.
2. Whether v1 may rely on a CLI-backed adapter while the SDK path is still being proven.
3. Whether jobs may directly mutate repositories or must stop at summary/diff/PR-draft boundaries.
4. Which notification target matters first.
5. Whether manual/webhook triggers should be part of v1 or deferred until after cron-based scheduling works.

## Initial todo breakdown

1. **Feasibility spike for unattended Copilot execution**
   - validate headless auth/session reuse
   - validate agent and skill invocation surface
   - validate prompt/output capture and timeout handling
   - decide the initial adapter backend

2. **Scaffold project and choose runtime/tooling**
   - create the runner CLI shell
   - establish module boundaries
   - choose config, logging, and test libraries

3. **Define config schema and validation layer**
   - formalize job fields and defaults
   - add schema validation and actionable error messages
   - create example configs

4. **Implement SQLite state store and run history**
   - design tables
   - persist run lifecycle state
   - store config snapshots and artifacts

5. **Implement job locking and due-job selection**
   - prevent duplicate execution
   - honor concurrency policy
   - compute next due jobs deterministically

6. **Implement isolated workspace manager**
   - create worktree/temp workspace lifecycle
   - capture diffs and artifacts
   - clean up stale workspaces

7. **Implement hook/script runner**
   - `pre`, `validate`, and `post` phases
   - timeout and failure policy
   - structured step logs

8. **Implement Copilot adapter abstraction and initial backend**
   - define backend contract
   - implement CLI-backed backend
   - normalize outputs for downstream consumers

9. **Implement orchestrator**
   - connect config, locking, workspace, hooks, adapter, and persistence
   - generate run summaries and statuses

10. **Implement operational commands**
    - `run-due`
    - `history`
    - `retry`
    - `validate-config`

11. **Implement notifications and retention**
    - local summaries
    - optional webhook/script sinks
    - artifact cleanup policies

12. **Add tests and operator documentation**
    - unit/integration/smoke coverage
    - setup instructions
    - example cron entries and operating guidance

## Recommended first delivery slice

Build a thin vertical slice first:

- one local repository target
- one configured job
- manual `run <job>` plus `run-due`
- CLI-backed adapter
- SQLite run history
- `pre`/`validate`/`post` hooks
- local JSON run summary

That slice is enough to prove the architecture end to end before adding Slack, GitHub automation, or SDK support.
