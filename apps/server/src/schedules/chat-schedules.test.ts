import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTaskStore } from "../tasks/task-queue.js";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createChatSchedules } from "./chat-schedules.js";
import { openScheduleStore } from "./schedule-store.js";
import type { ChatTask } from "../tasks/task-queue.js";

const task: ChatTask = {
  id: "task",
  agentId: "dev",
  botId: 123,
  chatId: 42,
  prompt: "Schedule a review",
  origin: { platform: "telegram", botId: 123, chatId: 42 },
};
const now = Date.parse("2027-01-01T08:00:00Z");
let store: ReturnType<typeof openScheduleStore>;
let service: ReturnType<typeof createChatSchedules>;
let reachable: boolean;
let dir: string;
let tasks: ReturnType<typeof openTaskStore>;
const input = {
  name: "Review",
  prompt: "Review the results and report.",
  timeZone: "UTC",
  cadence: { kind: "once" as const, date: "2027-01-01", time: "08:20" },
};
beforeEach(() => {
  reachable = true;
  dir = mkdtempSync(join(tmpdir(), "nimbot-chat-schedules-"));
  const path = join(dir, "server.sqlite");
  tasks = openTaskStore(path);
  store = openScheduleStore(path, { now: () => now });
  service = createChatSchedules({
    agentId: "dev",
    store,
    canReach: () => reachable,
    now: () => now,
  });
});
afterEach(() => {
  store.close();
  tasks.close();
  rmSync(dir, { recursive: true, force: true });
});
async function call(
  action: string,
  args: Record<string, unknown> = {},
  source = task,
) {
  const handler = service.handlers.find(
    ({ operation }) => operation === `schedule.${action}`,
  )!;
  const data = handler.validate(args);
  expect(data).toBeDefined();
  return handler.execute(source, data!, {
    invocationId: "test",
    signal: new AbortController().signal,
  });
}
it.each([
  { kind: "once", date: "2027-01-01", time: "08:20" },
  { kind: "daily", time: "09:00" },
  { kind: "weekly", time: "09:00", weekdays: [1] },
  { kind: "interval", minutes: 20 },
  { kind: "cron", expression: "0 9 * * *" },
  { kind: "webhook" },
])("creates %j immediately without confirmation", async (cadence) => {
  const result = await call("create", { ...input, cadence });
  expect(result).toMatchObject({ schedule: { enabled: true } });
  expect(store.listByAgent("dev")).toHaveLength(1);
});
it("resolves a 20-minute delay and provides local context", async () => {
  expect(await call("context")).toEqual({
    timeZone: "UTC",
    localDate: "2027-01-01",
    localTime: "08:00",
  });
  expect(await call("create", input)).toMatchObject({
    schedule: { nextRunAt: now + 20 * 60_000 },
  });
});
it.each(["telegram", "web"] as const)(
  "manages persisted schedules from %s",
  async (platform) => {
    const source: ChatTask =
      platform === "web"
        ? {
            id: "web",
            agentId: "dev",
            prompt: "Review",
            origin: { platform: "web", agentId: "dev" },
          }
        : task;
    const call = (action: string, args: Record<string, unknown> = {}) => {
      const handler = service.handlers.find(
        (item) => item.operation === `schedule.${action}`,
      )!;
      expect(handler.authorize?.(source, args)).toBe(true);
      return handler.execute(source, handler.validate(args)!, {
        invocationId: "web-test",
        signal: new AbortController().signal,
      });
    };
    expect(service.operations(source)).toHaveLength(7);
    await call("create", input);
    const id = store.listByAgent("dev")[0]!.id;
    expect(store.get(id)?.deliveryChannel).toBe(platform);
    expect(await call("context")).toMatchObject({ timeZone: "UTC" });
    expect(await call("list")).toMatchObject({
      schedules: [{ id, name: "Review" }],
    });
    expect(JSON.stringify(await call("list"))).not.toContain(input.prompt);
    expect(await call("get", { id })).toMatchObject({
      schedule: { id, prompt: input.prompt },
      runs: [],
    });
    expect(
      await call("update", {
        ...input,
        id,
        name: "New",
        deliveryChannel: "discord",
      }),
    ).toMatchObject({ schedule: { name: "New", deliveryChannel: "discord" } });
    expect(await call("update", { ...input, id })).toMatchObject({
      schedule: { deliveryChannel: "discord" },
    });
    expect(await call("set_enabled", { id, enabled: false })).toMatchObject({
      schedule: { enabled: false },
    });
    expect(await call("set_enabled", { id, enabled: true })).toMatchObject({
      schedule: { enabled: true },
    });
    expect(await call("delete", { id })).toEqual({ status: "deleted" });
    expect(await call("delete", { id })).toEqual({ status: "not_found" });
  },
);
it("supports scheduled Telegram and Discord tasks, rejecting other agents and delegated tasks", async () => {
  expect(service.operations({ ...task, scheduleId: "s" })).toContain(
    "schedule.delete",
  );
  expect(service.operations({ ...task, agentId: "other" })).toEqual([]);
  expect(
    service.operations({
      ...task,
      origin: {
        platform: "delegated",
        delegationId: "d",
        sourceAgentId: "other",
        parentTaskId: "p",
      },
    }),
  ).toEqual([]);
  await call("create", input, {
    ...task,
    origin: {
      platform: "discord",
      botId: "11",
      ownerId: "22",
      channelId: "33",
    },
  });
  expect(store.listByAgent("dev")[0]?.deliveryChannel).toBe("discord");
  reachable = false;
  expect(service.operations(task)).toEqual([]);
  await expect(call("create", input)).rejects.toThrow("unavailable");
});
it("never reads or modifies another agent's schedules", async () => {
  const foreign = store.create({ ...input, agentId: "other" });
  for (const action of ["get", "delete", "set_enabled", "update"]) {
    const args =
      action === "update"
        ? { ...input, id: foreign.id }
        : {
            id: foreign.id,
            ...(action === "set_enabled" ? { enabled: false } : {}),
          };
    expect(await call(action, args)).toEqual({ status: "not_found" });
  }
  expect(store.get(foreign.id)).toEqual(foreign);
  expect(await call("list")).toEqual({ schedules: [] });
});
it("validates settings and limits without writing invalid schedules", async () => {
  expect(
    await call("create", {
      ...input,
      cadence: { kind: "interval", minutes: 1 },
    }),
  ).toMatchObject({ status: "invalid" });
  expect(
    await call("create", { ...input, timeZone: "Europe/Madrid" }),
  ).toMatchObject({ status: "invalid" });
  for (let i = 0; i < 20; i++) await call("create", input);
  expect(await call("create", input)).toMatchObject({ status: "invalid" });
  const handler = service.handlers.find(
    ({ operation }) => operation === "schedule.create",
  )!;
  expect(handler.validate({ ...input, unexpected: true })).toBeUndefined();
  expect(
    handler.validate({ ...input, cadence: { kind: "daily" } }),
  ).toBeUndefined();
});
it("never exposes webhook tokens", async () => {
  await call("create", { ...input, cadence: { kind: "webhook" } });
  const id = store.listByAgent("dev")[0]!.id;
  const token = store.webhookToken(id)!;
  expect(token).toBeTruthy();
  expect(JSON.stringify(await call("get", { id }))).not.toContain(token);
});
