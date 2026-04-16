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

describe("real CLI smoke", () => {
  it.runIf(process.env.COPILOT_SCHEDULER_RUN_REAL_CLI_SMOKE === "1")(
    "executes the real copilot CLI adapter",
    async () => {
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
  - id: smoke
    schedule: "* * * * *"
    cwd: ./repo
    prompt: |
      Reply with exactly: smoke-ok
    adapter:
      type: cli
      command: copilot
      outputFormat: json
      availableTools: []
`,
        "utf8",
      );

      const config = await loadConfig({ configPath, env: process.env });
      const store = new StateStore(join(root, ".scheduler", "state.db"));
      store.initialize();
      const orchestrator = createOrchestrator({ config, store });

      const result = await orchestrator.runJobById({
        jobId: "smoke",
        trigger: "manual",
        now: new Date(),
      });

      expect(result.status).toBe("success");
      expect(result.summary.toLowerCase()).toContain("smoke-ok");
    },
    120_000,
  );
});
