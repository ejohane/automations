import { mkdir, writeFile } from "node:fs/promises";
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

describe("retry behavior", () => {
  it("retries a failed run until a later attempt succeeds", async () => {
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
  - id: retry-demo
    schedule: "* * * * *"
    cwd: ./repo
    prompt: hello
    retries:
      attempts: 2
      backoffMs: 0
    adapter:
      type: mock
      response: "done"
    hooks:
      validate:
        - command: 'test "$RUN_ATTEMPT" -ge 2'
`,
      "utf8",
    );

    const config = await loadConfig({ configPath, env: {} });
    const store = new StateStore(join(root, ".scheduler", "state.db"));
    store.initialize();
    const orchestrator = createOrchestrator({ config, store });

    const result = await orchestrator.runJobById({
      jobId: "retry-demo",
      trigger: "manual",
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(result.status).toBe("success");
    const history = store.listRuns({ jobId: "retry-demo" });
    expect(history).toHaveLength(2);
    expect(history[0]?.status).toBe("success");
    expect(history[1]?.status).toBe("failed");
  });
});
