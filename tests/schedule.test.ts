import { describe, expect, it } from "vitest";

import { evaluateSchedule } from "../src/scheduler/schedule.js";

describe("evaluateSchedule", () => {
  it("marks a never-run job due at the latest elapsed schedule", () => {
    const result = evaluateSchedule({
      schedule: "*/5 * * * *",
      now: new Date("2026-01-01T10:02:00.000Z"),
    });

    expect(result.due).toBe(true);
    expect(result.scheduledFor?.toISOString()).toBe("2026-01-01T10:00:00.000Z");
    expect(result.nextDueAt.toISOString()).toBe("2026-01-01T10:05:00.000Z");
  });

  it("advances from the last scheduled execution", () => {
    const result = evaluateSchedule({
      schedule: "*/5 * * * *",
      now: new Date("2026-01-01T10:06:00.000Z"),
      lastScheduledFor: new Date("2026-01-01T10:00:00.000Z"),
    });

    expect(result.due).toBe(true);
    expect(result.scheduledFor?.toISOString()).toBe("2026-01-01T10:05:00.000Z");
    expect(result.nextDueAt.toISOString()).toBe("2026-01-01T10:10:00.000Z");
  });
});
