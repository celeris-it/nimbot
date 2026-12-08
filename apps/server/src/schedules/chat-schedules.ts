import { z } from "zod";
import type { ServerToolHandler } from "../tasks/tool-dispatch.js";
import type { RoutedTask } from "../tasks/task-queue.js";
import {
  SCHEDULE_LIMITS,
  ScheduleValidationError,
  type Schedule,
  type ScheduleInput,
  type ScheduleOrigin,
  type ScheduleStore,
} from "./schedule-store.js";

const settings = z.strictObject({
  name: z.string().trim().min(1).max(SCHEDULE_LIMITS.maxNameLength),
  prompt: z.string().trim().min(1).max(SCHEDULE_LIMITS.maxPromptLength),
  timeZone: z.string(),
  deliveryChannel: z
    .enum(["telegram", "discord", "whatsapp", "web"])
    .optional(),
  cadence: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("webhook") }),
    z.strictObject({
      kind: z.literal("once"),
      date: z.string(),
      time: z.string(),
    }),
    z.strictObject({ kind: z.literal("daily"), time: z.string() }),
    z.strictObject({
      kind: z.literal("weekly"),
      time: z.string(),
      weekdays: z.array(z.number()).max(7),
    }),
    z.strictObject({ kind: z.literal("interval"), minutes: z.number() }),
    z.strictObject({
      kind: z.literal("cron"),
      expression: z.string().max(SCHEDULE_LIMITS.maxCronExpressionLength),
    }),
  ]),
});

function formatRun(at: number, timeZone: string) {
  const date = new Intl.DateTimeFormat("en", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(at);
  return `${date} (${timeZone})`;
}

export type ListedSchedule = Pick<
  Schedule,
  "name" | "enabled" | "nextRunAt" | "timeZone"
> &
  Partial<Pick<Schedule, "deliveryChannel">> & {
    cadence: Pick<Schedule["cadence"], "kind">;
  };

export function formatScheduleList(
  schedules: ListedSchedule[],
  agentName: string,
  manage: string,
) {
  if (!schedules.length) return `No schedules for ${agentName}. ${manage}`;
  const rows = schedules.map((schedule) => {
    const state = `${schedule.name} — ${schedule.enabled ? "Enabled" : "Disabled"}`;
    const channel =
      schedule.deliveryChannel === "web"
        ? "Web"
        : schedule.deliveryChannel === "discord"
          ? "Discord"
          : schedule.deliveryChannel === "whatsapp"
            ? "WhatsApp"
            : "Telegram";
    const next =
      schedule.cadence.kind === "webhook"
        ? "Runs on webhook request"
        : schedule.nextRunAt === null
          ? `Next run: No upcoming run (${schedule.timeZone})`
          : `Next run: ${formatRun(schedule.nextRunAt, schedule.timeZone)}`;
    return `${state}\n${next}\nDelivery via ${channel}`;
  });
  return `Schedules for ${agentName}:\n\n${rows.join("\n\n")}\n\n${manage}`;
}

export function createChatSchedules(config: {
  agentId: string;
  store: Pick<
    ScheduleStore,
    | "getDefaultTimeZone"
    | "create"
    | "get"
    | "listByAgent"
    | "recentRuns"
    | "update"
    | "remove"
    | "setEnabled"
  >;
  canReach(origin: ScheduleOrigin): boolean;
  now?: () => number;
}) {
  const now = config.now ?? Date.now;
  function eligible(task: RoutedTask) {
    return (
      task.agentId === config.agentId &&
      task.origin.platform !== "delegated" &&
      config.canReach(task.origin)
    );
  }
  const empty = z.strictObject({});
  const target = z.strictObject({ id: z.string().uuid() });
  const schemas = {
    context: empty,
    list: empty,
    get: target,
    create: settings,
    update: settings.extend({ id: z.string().uuid() }),
    delete: target,
    set_enabled: target.extend({ enabled: z.boolean() }),
  };
  const handlers: ServerToolHandler[] = Object.entries(schemas).map(
    ([action, schema]) => ({
      operation: `schedule.${action}`,
      write: !["context", "list", "get"].includes(action),
      validate: (args) => schema.safeParse(args).data,
      authorize: eligible,
      async execute(task, args) {
        if (!eligible(task) || task.origin.platform === "delegated")
          throw new Error("Schedules unavailable");
        const id = typeof args.id === "string" ? args.id : undefined;
        const current = id ? config.store.get(id) : undefined;
        if (id && current?.agentId !== config.agentId)
          return { status: "not_found" };
        try {
          if (action === "context") {
            const timeZone = config.store.getDefaultTimeZone();
            const parts = new Intl.DateTimeFormat("en-CA", {
              timeZone,
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
              hour: "2-digit",
              minute: "2-digit",
              hourCycle: "h23",
            }).formatToParts(now());
            const { year, month, day, hour, minute } = Object.fromEntries(
              parts.map(({ type, value }) => [type, value]),
            );
            return {
              timeZone,
              localDate: `${year}-${month}-${day}`,
              localTime: `${hour}:${minute}`,
            };
          }
          // Keep listings below the tool response size limit; get returns full settings.
          if (action === "list")
            return {
              schedules: config.store
                .listByAgent(config.agentId)
                .map(
                  ({
                    id,
                    name,
                    enabled,
                    nextRunAt,
                    timeZone,
                    deliveryChannel,
                    cadence,
                  }) => ({
                    id,
                    name,
                    enabled,
                    nextRunAt,
                    timeZone,
                    deliveryChannel,
                    cadence,
                  }),
                ),
            };
          if (action === "get")
            return {
              schedule: current,
              runs: config.store.recentRuns(id!, 10),
            };
          if (action === "delete")
            return {
              status: config.store.remove(id!) ? "deleted" : "not_found",
            };
          if (action === "set_enabled")
            return {
              schedule: config.store.setEnabled(id!, args.enabled as boolean),
            };
          const data = settings.parse(
            Object.fromEntries(
              Object.entries(args).filter(([key]) => key !== "id"),
            ),
          );
          if (
            action === "create" &&
            data.timeZone !== config.store.getDefaultTimeZone()
          )
            return {
              status: "invalid",
              message:
                "Use the current schedule time zone from schedule_context.",
            };
          const input: ScheduleInput = {
            ...data,
            deliveryChannel:
              data.deliveryChannel ??
              current?.deliveryChannel ??
              task.origin.platform,
            cadence:
              data.cadence.kind === "interval"
                ? { ...data.cadence, anchor: current?.createdAt ?? now() }
                : data.cadence,
          };
          return {
            schedule:
              action === "create"
                ? config.store.create({ ...input, agentId: config.agentId })
                : config.store.update(id!, input),
          };
        } catch (error) {
          if (error instanceof ScheduleValidationError)
            return { status: "invalid", message: error.message };
          throw error;
        }
      },
    }),
  );
  return {
    handlers,
    operations: (task: RoutedTask) =>
      eligible(task) ? handlers.map(({ operation }) => operation) : [],
  };
}
