import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface ProcessRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  startedAt: Date;
  finishedAt: Date;
}

export async function runShellCommand(options: {
  command: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
  shell?: string;
  logPath: string;
}): Promise<ProcessRunResult> {
  await mkdir(dirname(options.logPath), { recursive: true });
  const startedAt = new Date();

  return new Promise<ProcessRunResult>((resolve, reject) => {
    const child = spawn(options.command, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      shell: options.shell ?? "/bin/bash",
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let finished = false;

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 1_000).unref();
    }, options.timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (error) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (exitCode) => {
      if (finished) {
        return;
      }
      finished = true;
      clearTimeout(timer);
      const finishedAt = new Date();
      writeFile(
        options.logPath,
        JSON.stringify(
          {
            command: options.command,
            cwd: options.cwd,
            startedAt: startedAt.toISOString(),
            finishedAt: finishedAt.toISOString(),
            exitCode,
            stdout,
            stderr,
          },
          null,
          2,
        ),
        "utf8",
      ).then(
        () => {
          resolve({
            exitCode: exitCode ?? -1,
            stdout,
            stderr,
            startedAt,
            finishedAt,
          });
        },
        (error: unknown) => {
          reject(error as Error);
        },
      );
    });
  });
}
