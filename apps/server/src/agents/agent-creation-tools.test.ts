import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { ApprovalGate } from "../approvals/approval-gate.js";
import { openTaskStore, type RoutedTask } from "../tasks/task-queue.js";
import { ToolExecutionError } from "../tasks/tool-dispatch.js";
import { createDelegatedAgentRegistration } from "../telegram/agent-registration.js";
import {
  AGENT_CREATE_OPERATION,
  AGENT_CREATE_TARGET,
  MAX_CREATED_AGENTS,
  createAgentCreationTools,
} from "./agent-creation-tools.js";
import { openAgentRegistry } from "./agent-registry.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
});

function fixture(approve: boolean | "throw" = true) {
  const dir = mkdtempSync(join(tmpdir(), "nimbot-agent-create-"));
  const path = join(dir, "server.sqlite");
  const registry = openAgentRegistry(path);
  const tasks = openTaskStore(path);
  cleanups.push(() => {
    tasks.close();
    registry.close();
    rmSync(dir, { recursive: true, force: true });
  });
  registry.createPending({
    id: "creator",
    name: "Creator",
    ownerId: 42,
    ownerUserId: OWNER,
  });
  registry.setCanCreateAgents("creator", true);
  const provision = vi.fn(async () => {});
  const register = createDelegatedAgentRegistration(registry, provision);
  const setModel = vi.fn();
  let modelCheck: "ok" | "model_unavailable" | "effort_unavailable" = "ok";
  const actions: Parameters<ApprovalGate["guard"]>[1][] = [];
  const guard: ApprovalGate["guard"] = async (_task, action, run, signal) => {
    actions.push(action);
    if (approve === "throw") throw new Error("Unexpected approval request");
    if (!approve)
      return { status: "denied", requestId: "request", reason: "owner" };
    return {
      status: "executed",
      requestId: "request",
      result: await run(signal ?? new AbortController().signal),
    };
  };
  const tools = createAgentCreationTools({
    agentId: "creator",
    registry,
    tasks,
    canReach: (task) =>
      task.origin.platform === "telegram" && task.origin.chatId === 42,
    create: register,
    checkModel: async () => modelCheck,
    setModel,
  });
  const handler = tools.handlers(guard)[0]!;
  const start = (agentId = "creator", chatId = 42) => {
    tasks.enqueue({ agentId, botId: 1, chatId, prompt: "Create an agent" });
    return tasks.claimNextTask(agentId)!;
  };
  const task = start();
  const call = (
    args: Record<string, unknown>,
    invocationId: string = randomUUID(),
    on: RoutedTask = task,
  ) => {
    const valid = handler.validate(args);
    if (!valid) throw new Error("Invalid arguments");
    return handler.execute(on, valid, {
      invocationId,
      signal: new AbortController().signal,
    });
  };
  return {
    registry,
    tasks,
    tools,
    handler,
    task,
    start,
    call,
    provision,
    setModel,
    actions,
    setModelCheck: (value: typeof modelCheck) => {
      modelCheck = value;
    },
  };
}

it("offers the tool only to permitted personal agents in owner chat turns", () => {
  const f = fixture();
  expect(f.tools.operations(f.task)).toEqual([AGENT_CREATE_OPERATION]);
  // Another chat than the owner's is not reachable.
  f.tasks.finish(f.task.id, "completed", { ok: true, output: "done" });
  const stranger = f.start("creator", 7);
  expect(f.tools.operations(stranger)).toEqual([]);
  f.tasks.finish(stranger.id, "completed", { ok: true, output: "done" });
  const later = f.start();
  expect(f.tools.operations(later)).toEqual([AGENT_CREATE_OPERATION]);
  expect(f.handler.authorize?.(later, {})).toBe(true);
  f.registry.setCanCreateAgents("creator", false);
  expect(f.tools.operations(later)).toEqual([]);
  expect(f.handler.authorize?.(later, {})).toBe(false);
  expect(f.tools.operations({ ...later, scheduleId: "schedule" })).toEqual([]);
  expect(
    f.tools.operations({
      ...later,
      origin: { platform: "delegated" },
    } as unknown as RoutedTask),
  ).toEqual([]);
});

it("never grants the permission to a customer-facing agent", () => {
  const f = fixture();
  f.registry.createPending({
    id: "shop",
    name: "Shop",
    globalListening: true,
  });
  expect(() => f.registry.setCanCreateAgents("shop", true)).toThrow();
  expect(f.registry.get("shop")?.canCreateAgents).toBe(false);
});

it("asks the owner, then creates an unconnected agent with inherited ownership", async () => {
  const f = fixture();
  const invocationId = randomUUID();
  const result = (await f.call(
    { name: "  Researcher ", instructions: "Find sources." },
    invocationId,
  )) as { status: string; agentId: string; name: string; panelPath: string };
  expect(result).toMatchObject({ status: "created", name: "Researcher" });
  expect(result.panelPath).toBe(`/agents/${result.agentId}`);
  expect(f.actions).toEqual([
    expect.objectContaining({
      actionType: AGENT_CREATE_OPERATION,
      target: AGENT_CREATE_TARGET,
      ttlMs: 30_000,
      summary: expect.stringContaining("Researcher"),
    }),
  ]);
  expect(f.registry.get(result.agentId)).toMatchObject({
    name: "Researcher",
    instructions: "Find sources.",
    ownerId: 42,
    ownerUserId: OWNER,
    botId: null,
    globalListening: false,
    canCreateAgents: false,
    createdByAgentId: "creator",
  });
  expect(f.provision).toHaveBeenCalledWith(result.agentId);

  // A replay of the same invocation returns the same agent without asking again.
  expect(await f.call({ name: "Researcher" }, invocationId)).toEqual(result);
  expect(f.actions).toHaveLength(1);
  expect(f.registry.countCreatedBy("creator")).toBe(1);
});

it("creates nothing when the owner denies the request", async () => {
  const f = fixture(false);
  await expect(f.call({ name: "Denied" })).rejects.toEqual(
    new ToolExecutionError("denied"),
  );
  expect(f.registry.countCreatedBy("creator")).toBe(0);
  expect(f.provision).not.toHaveBeenCalled();
});

it("enforces the created agent limit before asking", async () => {
  const f = fixture();
  for (let i = 0; i < MAX_CREATED_AGENTS; i++)
    await f.call({ name: `Agent ${i}` });
  const asked = f.actions.length;
  expect(await f.call({ name: "One too many" })).toMatchObject({
    status: "rejected",
  });
  expect(f.actions).toHaveLength(asked);
  expect(f.registry.countCreatedBy("creator")).toBe(MAX_CREATED_AGENTS);
});

it("checks an optional model before asking and saves it for the new agent", async () => {
  const f = fixture();
  const model = { providerId: "openai", modelId: "gpt-test" };
  f.setModelCheck("model_unavailable");
  expect(await f.call({ name: "Modeled", model })).toMatchObject({
    status: "rejected",
  });
  expect(f.actions).toHaveLength(0);
  f.setModelCheck("ok");
  const result = (await f.call({ name: "Modeled", model })) as {
    agentId: string;
  };
  expect(f.setModel).toHaveBeenCalledWith(result.agentId, model);
});

it("rejects unknown or oversized arguments", () => {
  const f = fixture("throw");
  expect(f.handler.validate({ name: "" })).toBeUndefined();
  expect(f.handler.validate({ name: "x".repeat(129) })).toBeUndefined();
  expect(
    f.handler.validate({ name: "Ok", instructions: "x".repeat(4001) }),
  ).toBeUndefined();
  expect(
    f.handler.validate({ name: "Ok", globalListening: true }),
  ).toBeUndefined();
  expect(f.handler.validate({ name: "Ok" })).toEqual({
    name: "Ok",
    instructions: "",
  });
});
