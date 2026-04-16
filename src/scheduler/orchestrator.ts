import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

import { createCopilotAdapter, renderPrompt } from "../copilot/adapter.js";
import type {
  AutomationConfig,
  JobConfig,
  JobRunResult,
  RunStatus,
  RunTrigger,
  WorkspaceHandle,
} from "../types/config.js";
import { runHooks, HookExecutionError } from "../hooks/runner.js";
import { dispatchNotifications } from "../notifications/dispatcher.js";
import { evaluateSchedule } from "./schedule.js";
import type { StateStore } from "../state/store.js";
import {
  captureWorkspaceArtifacts,
  cleanupExpiredArtifacts,
  cleanupExpiredWorkspaces,
  prepareWorkspace,
} from "../workspace/manager.js";

export function createOrchestrator(options: {
  config: AutomationConfig;
  store: StateStore;
}) {
  return {
    runJobById: (input: {
      jobId: string;
      trigger: RunTrigger;
      now: Date;
      dryRun?: boolean;
    }) =>
      runJobWithRetries({
        ...options,
        job: getJob(options.config, input.jobId),
        trigger: input.trigger,
        now: input.now,
        scheduledFor: input.now,
        dryRun: input.dryRun ?? false,
      }),
    runDueJobs: async (input: { now: Date; dryRun?: boolean }) => {
      const dueJobs = options.config.jobs
        .map((job) => {
          const state = options.store.getJobState(job.id);
          const evaluation = evaluateSchedule({
            schedule: job.schedule,
            now: input.now,
            lastScheduledFor: state?.lastScheduledFor,
          });
          return { job, evaluation };
        })
        .filter(({ evaluation }) => evaluation.due && evaluation.scheduledFor)
        .sort((left, right) =>
          (left.evaluation.scheduledFor?.getTime() ?? 0) -
          (right.evaluation.scheduledFor?.getTime() ?? 0),
        );

      const results: JobRunResult[] = [];
      for (const due of dueJobs) {
        results.push(
          await runJobWithRetries({
            ...options,
            job: due.job,
            trigger: "scheduled",
            now: input.now,
            scheduledFor: due.evaluation.scheduledFor!,
            dryRun: input.dryRun ?? false,
          }),
        );
      }
      return results;
    },
    listJobs: (now: Date) =>
      options.config.jobs.map((job) => {
        const state = options.store.getJobState(job.id);
        const evaluation = evaluateSchedule({
          schedule: job.schedule,
          now,
          lastScheduledFor: state?.lastScheduledFor,
        });
        return {
          jobId: job.id,
          cwd: job.cwd,
          due: evaluation.due,
          scheduledFor: evaluation.scheduledFor,
          nextDueAt: evaluation.nextDueAt,
        };
      }),
    retryRun: async (input: { runId: string; now: Date; dryRun?: boolean }) => {
      const run = options.store.getRun(input.runId);
      const snapshot = options.store.getConfigSnapshot(run.configSnapshotId);
      const job = JSON.parse(snapshot.content) as JobConfig;
      return runJobWithRetries({
        ...options,
        job,
        trigger: "retry",
        now: input.now,
        scheduledFor: new Date(run.scheduledFor),
        dryRun: input.dryRun ?? false,
        originalRunId: run.id,
      });
    },
  };
}

async function runJobWithRetries(options: {
  config: AutomationConfig;
  store: StateStore;
  job: JobConfig;
  trigger: RunTrigger;
  now: Date;
  scheduledFor: Date;
  dryRun: boolean;
  originalRunId?: string;
}): Promise<JobRunResult> {
  let seedRunId = options.originalRunId;
  let lastResult: JobRunResult | undefined;

  for (let attempt = 1; attempt <= options.job.retries.attempts; attempt += 1) {
    const result = await runJob({
      ...options,
      attempt,
      originalRunId: attempt === 1 ? options.originalRunId : seedRunId,
    });
    if (!seedRunId) {
      seedRunId = result.runId;
    }
    lastResult = result;
    if (result.status === "success" || result.status === "skipped") {
      return result;
    }
    if (attempt < options.job.retries.attempts && options.job.retries.backoffMs > 0) {
      await delay(options.job.retries.backoffMs);
    }
  }

  if (!lastResult) {
    throw new Error(`Job ${options.job.id} did not produce any run results`);
  }
  return lastResult;
}

async function runJob(options: {
  config: AutomationConfig;
  store: StateStore;
  job: JobConfig;
  trigger: RunTrigger;
  now: Date;
  scheduledFor: Date;
  dryRun: boolean;
  attempt: number;
  originalRunId?: string;
}): Promise<JobRunResult> {
  const runId = randomUUID();
  let lockHeld = false;
  let workspace = syntheticWorkspace(options.config.stateDir, options.job, runId);

  if (options.job.concurrency.policy === "forbid") {
    const lock = options.store.acquireLock({
      jobId: options.job.id,
      runId,
      now: options.now,
      ttlMs: options.job.timeoutMs,
    });
    if (!lock.acquired) {
      return skippedResult(runId, options.job, options.scheduledFor, options.now);
    }
    lockHeld = true;
  }

  const snapshotId = options.store.insertConfigSnapshot({
    jobId: options.job.id,
    sourcePath: options.config.sourcePath,
    content: JSON.stringify(options.job),
    createdAt: options.now,
  });

  options.store.insertRun({
    id: runId,
    jobId: options.job.id,
    status: options.dryRun ? "skipped" : "running",
    trigger: options.trigger,
    scheduledFor: options.scheduledFor,
    startedAt: options.now,
    configSnapshotId: snapshotId,
    attempt: options.attempt,
    originalRunId: options.originalRunId,
    workspacePath: workspace.path,
  });

  try {
    workspace = await prepareWorkspace({
      stateDir: options.config.stateDir,
      job: options.job,
      runId,
      now: options.now,
    });

    if (options.dryRun) {
      const summaryArtifactPath = await writeSummaryArtifact({
        workspace,
        runId,
        payload: {
          runId,
          jobId: options.job.id,
          status: "skipped",
          summary: "Dry run completed without invoking hooks or Copilot",
        },
      });
      options.store.finishRun({
        id: runId,
        status: "skipped",
        finishedAt: options.now,
        summary: "Dry run completed without invoking hooks or Copilot",
        workspacePath: workspace.path,
      });
      options.store.updateJobState({
        jobId: options.job.id,
        lastScheduledFor: options.scheduledFor,
        lastRunId: runId,
        lastStatus: "skipped",
        updatedAt: options.now,
      });
      return {
        runId,
        jobId: options.job.id,
        status: "skipped",
        summary: "Dry run completed without invoking hooks or Copilot",
        scheduledFor: options.scheduledFor,
        startedAt: options.now,
        finishedAt: options.now,
        workspace,
        summaryArtifactPath,
      };
    }

    const preSteps = await runHooks({
      phase: "pre",
      hooks: options.job.hooks.pre,
      workspace,
      runId,
      env: withRunContextEnv(options.job, workspace, runId, options.attempt),
    });
    persistSteps(options.store, runId, preSteps);

    const prompt = renderPrompt(options.job, {
      job: options.job,
      runId,
      workspace,
      prompt: options.job.prompt,
      now: options.now,
    });
    const adapter = createCopilotAdapter(options.config, options.job);
    const copilotResult = await adapter.run({
      job: options.job,
      runId,
      workspace,
      prompt,
      now: options.now,
    });
    options.store.insertRunStep({
      id: randomUUID(),
      runId,
      phase: "copilot",
      name: "copilot",
      status: copilotResult.status,
      startedAt: copilotResult.startedAt,
      finishedAt: copilotResult.finishedAt,
      exitCode: copilotResult.exitCode,
      logPath: copilotResult.transcriptPath,
      summary: copilotResult.summary,
    });
    if (copilotResult.status !== "success") {
      throw new Error(copilotResult.summary);
    }

    const validateSteps = await runHooks({
      phase: "validate",
      hooks: options.job.hooks.validate,
      workspace,
      runId,
      env: withRunContextEnv(options.job, workspace, runId, options.attempt),
    });
    persistSteps(options.store, runId, validateSteps);

    const postSteps = await runHooks({
      phase: "post",
      hooks: options.job.hooks.post,
      workspace,
      runId,
      env: withRunContextEnv(options.job, workspace, runId, options.attempt),
    });
    persistSteps(options.store, runId, postSteps);

    const artifacts = await captureWorkspaceArtifacts({ workspace, runId });
    options.store.insertArtifact({
      id: randomUUID(),
      runId,
      kind: "diff",
      path: artifacts.diffPath,
      metadataJson: JSON.stringify({ kind: "diff" }),
      createdAt: new Date(),
    });
    options.store.insertArtifact({
      id: randomUUID(),
      runId,
      kind: "patch",
      path: artifacts.patchPath,
      metadataJson: JSON.stringify({ kind: "patch" }),
      createdAt: new Date(),
    });

    const finishedAt = new Date();
    const summary = copilotResult.summary;
    const summaryArtifactPath = await writeSummaryArtifact({
      workspace,
      runId,
      payload: {
        runId,
        jobId: options.job.id,
        status: "success",
        summary,
        scheduledFor: options.scheduledFor.toISOString(),
        startedAt: options.now.toISOString(),
        finishedAt: finishedAt.toISOString(),
        workspacePath: workspace.path,
        response: copilotResult.response,
      },
    });
    options.store.insertArtifact({
      id: randomUUID(),
      runId,
      kind: "summary",
      path: summaryArtifactPath,
      metadataJson: JSON.stringify({ kind: "summary" }),
      createdAt: finishedAt,
    });
    await dispatchNotifications({
      notifications: options.job.notifications,
      runId,
      jobId: options.job.id,
      status: "success",
      summary,
      summaryArtifactPath,
      workspacePath: workspace.path,
      store: options.store,
      now: finishedAt,
    });

    options.store.finishRun({
      id: runId,
      status: "success",
      finishedAt,
      summary,
      workspacePath: workspace.path,
    });
    options.store.updateJobState({
      jobId: options.job.id,
      lastScheduledFor: options.scheduledFor,
      lastRunId: runId,
      lastStatus: "success",
      updatedAt: finishedAt,
    });

    await cleanupExpiredWorkspaces({
      stateDir: options.config.stateDir,
      retentionDays: options.job.retention.days,
      now: finishedAt,
    });
    await cleanupExpiredArtifacts({
      stateDir: options.config.stateDir,
      retentionDays: options.job.retention.days,
      now: finishedAt,
    });

    return {
      runId,
      jobId: options.job.id,
      status: "success",
      summary,
      scheduledFor: options.scheduledFor,
      startedAt: options.now,
      finishedAt,
      workspace,
      summaryArtifactPath,
    };
  } catch (error) {
    const finishedAt = new Date();
    const message =
      error instanceof HookExecutionError ? error.step.summary : toErrorMessage(error);
    const summaryArtifactPath = await writeSummaryArtifact({
      workspace,
      runId,
      payload: {
        runId,
        jobId: options.job.id,
        status: "failed",
        summary: message,
        scheduledFor: options.scheduledFor.toISOString(),
        startedAt: options.now.toISOString(),
        finishedAt: finishedAt.toISOString(),
        workspacePath: workspace.path,
      },
    });

    options.store.insertArtifact({
      id: randomUUID(),
      runId,
      kind: "summary",
      path: summaryArtifactPath,
      metadataJson: JSON.stringify({ kind: "summary" }),
      createdAt: finishedAt,
    });
    options.store.finishRun({
      id: runId,
      status: "failed",
      finishedAt,
      summary: message,
      errorMessage: message,
      workspacePath: workspace.path,
    });
    options.store.updateJobState({
      jobId: options.job.id,
      lastScheduledFor: options.scheduledFor,
      lastRunId: runId,
      lastStatus: "failed",
      updatedAt: finishedAt,
    });
    await dispatchNotifications({
      notifications: options.job.notifications,
      runId,
      jobId: options.job.id,
      status: "failed",
      summary: message,
      summaryArtifactPath,
      workspacePath: workspace.path,
      store: options.store,
      now: finishedAt,
    });

    return {
      runId,
      jobId: options.job.id,
      status: "failed",
      summary: message,
      scheduledFor: options.scheduledFor,
      startedAt: options.now,
      finishedAt,
      workspace,
      summaryArtifactPath,
    };
  } finally {
    if (lockHeld) {
      options.store.releaseLock(options.job.id, runId);
    }
  }
}

function persistSteps(store: StateStore, runId: string, steps: Awaited<ReturnType<typeof runHooks>>): void {
  for (const step of steps) {
    store.insertRunStep({
      id: step.id,
      runId,
      phase: step.phase,
      name: step.name,
      status: step.status,
      startedAt: step.startedAt,
      finishedAt: step.finishedAt,
      exitCode: step.exitCode,
      logPath: step.logPath,
      summary: step.summary,
    });
  }
}

function getJob(config: AutomationConfig, jobId: string): JobConfig {
  const job = config.jobs.find((entry) => entry.id === jobId);
  if (!job) {
    throw new Error(`Job "${jobId}" was not found in ${config.sourcePath}`);
  }
  return job;
}

function toErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function withRunContextEnv(
  job: JobConfig,
  workspace: WorkspaceHandle,
  runId: string,
  attempt: number,
): Record<string, string> {
  return {
    ...job.env,
    JOB_ID: job.id,
    RUN_ID: runId,
    RUN_ATTEMPT: String(attempt),
    WORKSPACE_PATH: workspace.path,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function writeSummaryArtifact(options: {
  workspace: WorkspaceHandle;
  runId: string;
  payload: Record<string, unknown>;
}): Promise<string> {
  await mkdir(options.workspace.artifactsDir, { recursive: true });
  const path = join(options.workspace.artifactsDir, "summary.json");
  await writeFile(path, JSON.stringify(options.payload, null, 2), "utf8");
  return path;
}

function skippedResult(
  runId: string,
  job: JobConfig,
  scheduledFor: Date,
  now: Date,
): JobRunResult {
  const workspace: WorkspaceHandle = {
    path: job.cwd,
    artifactsDir: job.cwd,
    metadataPath: join(job.cwd, "workspace.json"),
    type: "copy",
    sourcePath: job.cwd,
  };
  return {
    runId,
    jobId: job.id,
    status: "skipped",
    summary: "Skipped because a lock is already held for this job",
    scheduledFor,
    startedAt: now,
    finishedAt: now,
    workspace,
    summaryArtifactPath: join(job.cwd, "summary.json"),
  };
}

function syntheticWorkspace(
  stateDir: string,
  job: JobConfig,
  runId: string,
): WorkspaceHandle {
  return {
    path: job.cwd,
    artifactsDir: join(stateDir, "artifacts", runId),
    metadataPath: join(stateDir, "workspaces", runId, "workspace.json"),
    type: "copy",
    sourcePath: job.cwd,
  };
}
