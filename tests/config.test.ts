import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { loadConfig } from "../src/config/load-config.js";
import { cleanupDir, createTempDir } from "./helpers.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(cleanupDir));
});

describe("loadConfig", () => {
  it("loads valid config and applies safe defaults", async () => {
    const root = await createTempDir();
    tempDirs.push(root);
    await mkdir(join(root, "repo"), { recursive: true });

    const configPath = join(root, "automations.config.yaml");
    await writeFile(
      configPath,
      `
version: 1
jobs:
  - id: demo
    schedule: "*/5 * * * *"
    cwd: ./repo
    prompt: |
      Hello {{job.id}}
`,
      "utf8",
    );

    const config = await loadConfig({ configPath, env: {} });

    expect(config.jobs).toHaveLength(1);
    expect(config.jobs[0]?.timeoutMs).toBe(300000);
    expect(config.jobs[0]?.adapter.type).toBe("cli");
    expect(config.jobs[0]?.concurrency.policy).toBe("forbid");
    expect(config.jobs[0]?.retention.days).toBe(7);
    expect(config.trustedPaths).toContain(root);
  });

  it("rejects jobs outside trusted paths", async () => {
    const root = await createTempDir();
    tempDirs.push(root);
    await mkdir(join(root, "repo"), { recursive: true });

    const configPath = join(root, "automations.config.yaml");
    await writeFile(
      configPath,
      `
version: 1
trustedPaths:
  - ./repo
jobs:
  - id: demo
    schedule: "*/5 * * * *"
    cwd: ..
    prompt: bad
`,
      "utf8",
    );

    await expect(loadConfig({ configPath, env: {} })).rejects.toThrow(
      /trusted path/i,
    );
  });
});
