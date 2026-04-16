import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runCli } from "../src/cli/index.js";
import { cleanupDir, createGitRepo, createTempDir } from "./helpers.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(cleanupDir));
});

describe("CLI", () => {
  it("validates config and runs a due job", async () => {
    const root = await createTempDir();
    tempDirs.push(root);

    const repoPath = join(root, "repo");
    await mkdir(repoPath, { recursive: true });
    await createGitRepo(repoPath);

    const configPath = join(root, "automations.config.yaml");
    await writeFile(
      configPath,
      `
version: 1
jobs:
  - id: demo
    schedule: "* * * * *"
    cwd: ./repo
    prompt: hello
    adapter:
      type: mock
      response: "done"
`,
      "utf8",
    );

    const validate = await runCli([
      "validate-config",
      "--config",
      configPath,
    ]);
    expect(validate.exitCode).toBe(0);
    expect(validate.stdout).toContain("demo");

    const runDue = await runCli([
      "run-due",
      "--config",
      configPath,
      "--now",
      "2026-01-01T00:00:00.000Z",
    ]);
    expect(runDue.exitCode).toBe(0);
    expect(runDue.stdout).toContain("demo");

    const history = await runCli([
      "history",
      "demo",
      "--config",
      configPath,
    ]);
    expect(history.exitCode).toBe(0);
    expect(history.stdout).toContain("success");
  });
});
