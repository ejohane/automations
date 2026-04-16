import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { loadConfig } from "../src/config/load-config.js";
import { createOrchestrator } from "../src/scheduler/orchestrator.js";
import { StateStore } from "../src/state/store.js";
import { cleanupDir, createGitRepo, createTempDir } from "./helpers.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(cleanupDir));
});

describe("orchestrator", () => {
  it("runs hooks, writes artifacts, and isolates the workspace", async () => {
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
stateDir: .scheduler
jobs:
  - id: demo
    schedule: "* * * * *"
    cwd: ./repo
    prompt: |
      Create a generated file.
    adapter:
      type: mock
      response: "mock completed"
      writes:
        - path: reports/generated.txt
          content: "from mock adapter\\n"
    hooks:
      pre:
        - command: "printf pre > pre.txt"
      validate:
        - command: "test -f reports/generated.txt"
      post:
        - command: "printf post > post.txt"
`,
      "utf8",
    );

    const config = await loadConfig({ configPath, env: {} });
    const store = new StateStore(join(root, ".scheduler", "state.db"));
    store.initialize();
    const orchestrator = createOrchestrator({ config, store });

    const result = await orchestrator.runJobById({
      jobId: "demo",
      trigger: "manual",
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(result.status).toBe("success");
    const generated = await readFile(
      join(result.workspace.path, "reports", "generated.txt"),
      "utf8",
    );
    expect(generated).toBe("from mock adapter\n");

    await expect(
      readFile(join(repoPath, "reports", "generated.txt"), "utf8"),
    ).rejects.toThrow();

    const summaryText = await readFile(result.summaryArtifactPath, "utf8");
    expect(summaryText).toContain("\"status\": \"success\"");
  });
});
