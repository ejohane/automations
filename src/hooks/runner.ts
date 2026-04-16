import { join } from "node:path";
import { randomUUID } from "node:crypto";

import type {
  HookPhase,
  RunStatus,
  RunStepResult,
  ScriptHook,
  WorkspaceHandle,
} from "../types/config.js";
import { runShellCommand } from "../utils/process.js";

export class HookExecutionError extends Error {
  public constructor(
    message: string,
    public readonly step: RunStepResult,
  ) {
    super(message);
  }
}

export async function runHooks(options: {
  phase: HookPhase;
  hooks: ScriptHook[];
  workspace: WorkspaceHandle;
  runId: string;
  env: Record<string, string>;
}): Promise<RunStepResult[]> {
  const results: RunStepResult[] = [];

  for (const [index, hook] of options.hooks.entries()) {
    const logPath = join(
      options.workspace.artifactsDir,
      "logs",
      `${options.phase}-${index + 1}.json`,
    );
    const result = await runShellCommand({
      command: hook.command,
      cwd: options.workspace.path,
      env: options.env,
      timeoutMs: hook.timeoutMs,
      shell: hook.shell,
      logPath,
    });
    const status: RunStatus = result.exitCode === 0 ? "success" : "failed";
    const step: RunStepResult = {
      id: randomUUID(),
      phase: options.phase,
      name: hook.name,
      status,
      startedAt: result.startedAt,
      finishedAt: result.finishedAt,
      exitCode: result.exitCode,
      logPath,
      summary:
        status === "success"
          ? `${options.phase} hook completed`
          : `${options.phase} hook failed with exit code ${result.exitCode}`,
    };
    results.push(step);

    if (status === "failed" && !hook.allowFailure) {
      throw new HookExecutionError(step.summary, step);
    }
  }

  return results;
}
