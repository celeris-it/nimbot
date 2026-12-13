import { describe, expect, it } from "vitest";
import type { ScheduleRun } from "../../../server/src/panel/panel-contracts.js";
import { relativeUntil, runTone } from "./schedule-view.js";

const now = Date.UTC(2026, 11, 13, 6, 0);

describe("relativeUntil", () => {
  it("picks minutes, hours or days", () => {
    expect(relativeUntil("en", now + 5 * 60_000, now)).toBe("in 5 minutes");
    expect(relativeUntil("en", now + 14 * 3_600_000, now)).toBe("in 14 hours");
    expect(relativeUntil("en", now + 3 * 86_400_000, now)).toBe("in 3 days");
  });
});

describe("runTone", () => {
  const run = (overrides: Partial<ScheduleRun>): ScheduleRun => ({
    id: "run",
    scheduleId: "schedule",
    agentId: "agent",
    scheduledFor: now,
    outcome: "enqueued",
    taskId: "task",
    taskStatus: "completed",
    createdAt: now,
    ...overrides,
  });

  it("maps outcomes and task status to a tone", () => {
    expect(runTone(run({}))).toBe("success");
    expect(runTone(run({ taskStatus: "failed" }))).toBe("error");
    expect(runTone(run({ taskStatus: "running" }))).toBe("active");
    expect(runTone(run({ outcome: "missed", taskStatus: null }))).toBe(
      "warning",
    );
    expect(runTone(run({ taskStatus: null }))).toBe("unknown");
  });
});
