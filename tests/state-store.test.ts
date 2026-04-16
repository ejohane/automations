import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { StateStore } from "../src/state/store.js";
import { cleanupDir, createTempDir } from "./helpers.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(cleanupDir));
});

describe("StateStore", () => {
  it("persists runs and enforces locks", async () => {
    const root = await createTempDir();
    tempDirs.push(root);
    const store = new StateStore(join(root, "state.db"));
    store.initialize();

    const firstLock = store.acquireLock({
      jobId: "demo",
      runId: "run-1",
      now: new Date("2026-01-01T00:00:00.000Z"),
      ttlMs: 60_000,
    });
    const secondLock = store.acquireLock({
      jobId: "demo",
      runId: "run-2",
      now: new Date("2026-01-01T00:00:01.000Z"),
      ttlMs: 60_000,
    });

    expect(firstLock.acquired).toBe(true);
    expect(secondLock.acquired).toBe(false);

    const snapshotId = store.insertConfigSnapshot({
      jobId: "demo",
      sourcePath: "automations.config.yaml",
      content: "{\"demo\":true}",
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });

    store.insertRun({
      id: "run-1",
      jobId: "demo",
      status: "running",
      trigger: "manual",
      scheduledFor: new Date("2026-01-01T00:00:00.000Z"),
      startedAt: new Date("2026-01-01T00:00:00.000Z"),
      configSnapshotId: snapshotId,
      attempt: 1,
    });

    store.finishRun({
      id: "run-1",
      status: "success",
      finishedAt: new Date("2026-01-01T00:00:10.000Z"),
      summary: "done",
    });

    const history = store.listRuns({ jobId: "demo" });
    expect(history).toHaveLength(1);
    expect(history[0]?.status).toBe("success");
    expect(history[0]?.configSnapshotId).toBe(snapshotId);
  });
});
