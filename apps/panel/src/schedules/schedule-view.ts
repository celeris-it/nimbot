import type { ScheduleRun } from "../../../server/src/panel/panel-contracts.js";

const MINUTE = 60_000;

export function relativeUntil(locale: string, at: number, now: number) {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const minutes = Math.round((at - now) / MINUTE);
  if (Math.abs(minutes) < 60) return format.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 48) return format.format(hours, "hour");
  return format.format(Math.round(hours / 24), "day");
}

export type RunTone = "success" | "error" | "warning" | "active" | "unknown";

export function runTone(run: ScheduleRun): RunTone {
  if (run.outcome !== "enqueued") return "warning";
  switch (run.taskStatus) {
    case "completed":
      return "success";
    case "failed":
    case "interrupted":
      return "error";
    case "cancelled":
      return "warning";
    case "queued":
    case "running":
      return "active";
    default:
      return "unknown";
  }
}
