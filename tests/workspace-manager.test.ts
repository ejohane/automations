import { mkdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { prepareWorkspace } from "../src/workspace/manager.js";
import type { JobConfig } from "../src/types/config.js";
import { cleanupDir, createTempDir } from "./helpers.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(cleanupDir));
});

describe("prepareWorkspace", () => {
  it("falls back to a copy when a git repo has no commits yet", async () => {
    const root = await createTempDir();
    tempDirs.push(root);

    const repoPath = join(root, "repo");
    await mkdir(repoPath, { recursive: true });
    execFileSync("git", ["init"], { cwd: repoPath, stdio: "ignore" });

    const job: JobConfig = {
      id: "demo",
      schedule: "* * * * *",
      cwd: repoPath,
      prompt: "hello",
      skills: [],
      timeoutMs: 60_000,
      concurrency: { policy: "forbid" },
      output: { mode: "summary" },
      hooks: { pre: [], validate: [], post: [] },
      env: {},
      retries: { attempts: 1, backoffMs: 0 },
      retention: { days: 7 },
      notifications: [{ type: "local-summary" }],
      adapter: {
        type: "mock",
        response: "done",
        writes: [],
        exitCode: 0,
      },
    };

    const workspace = await prepareWorkspace({
      stateDir: join(root, ".scheduler"),
      job,
      runId: "run-1",
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(workspace.type).toBe("copy");
  });

  it("places copy workspaces outside the source tree when state lives inside the repo", async () => {
    const root = await createTempDir();
    tempDirs.push(root);

    const repoPath = join(root, "repo");
    await mkdir(repoPath, { recursive: true });
    execFileSync("git", ["init"], { cwd: repoPath, stdio: "ignore" });

    const job: JobConfig = {
      id: "demo-nested",
      schedule: "* * * * *",
      cwd: repoPath,
      prompt: "hello",
      skills: [],
      timeoutMs: 60_000,
      concurrency: { policy: "forbid" },
      output: { mode: "summary" },
      hooks: { pre: [], validate: [], post: [] },
      env: {},
      retries: { attempts: 1, backoffMs: 0 },
      retention: { days: 7 },
      notifications: [{ type: "local-summary" }],
      adapter: {
        type: "mock",
        response: "done",
        writes: [],
        exitCode: 0,
      },
    };

    const workspace = await prepareWorkspace({
      stateDir: join(repoPath, ".scheduler"),
      job,
      runId: "run-2",
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(workspace.type).toBe("copy");
    expect(workspace.path.startsWith(`${repoPath}/`)).toBe(false);
  });
});
