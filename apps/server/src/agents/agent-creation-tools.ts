import { z } from "zod";
import type { ApprovalGate } from "../approvals/approval-gate.js";
import { redactSummary } from "../approvals/approval-store.js";
import {
  modelSelection,
  type ModelSelection,
} from "../providers/usage-contracts.js";
import type { DelegatedAgentRegistrationInput } from "../telegram/agent-registration.js";
import type { RoutedTask, TaskStore } from "../tasks/task-queue.js";
import {
  ToolExecutionError,
  type ServerToolHandler,
} from "../tasks/tool-dispatch.js";
import type { openAgentRegistry } from "./agent-registry.js";

export const AGENT_CREATE_OPERATION = "agent.create";
/** One exact approval target, so a single rule can deny every creation by an agent. */
export const AGENT_CREATE_TARGET = "new-agent";
/** Live agents one agent may have created at a time. */
export const MAX_CREATED_AGENTS = 10;
export const AGENT_CREATE_NOTICE =
  "The new agent has no Telegram, Discord or WhatsApp connection and can't be managed by you. A person connects its channels and chats with it from the Nimbot panel.";

const input = z.strictObject({
  name: z.string().trim().min(1).max(128),
  instructions: z.string().max(4000).default(""),
  model: modelSelection.optional(),
});

type Registry = Pick<
  ReturnType<typeof openAgentRegistry>,
  "get" | "findCreatedByInvocation" | "countCreatedBy"
>;

/**
 * Server-owned authority for `agent.create`. Only an administrator-enabled personal agent
 * may create agents, from an owner chat turn, after the owner approves each creation.
 */
export function createAgentCreationTools(config: {
  agentId: string;
  registry: Registry;
  tasks: Pick<TaskStore, "getTask">;
  /** Rechecks current ownership and the saved channel binding. */
  canReach(task: RoutedTask): boolean;
  /** Saves the agent and starts it without waiting for its Host. */
  create(input: DelegatedAgentRegistrationInput): {
    agentId: string;
    name: string;
  };
  /** Checks a model against the creating agent's catalog, which all agents share. */
  checkModel(
    model: ModelSelection,
  ): Promise<"ok" | "model_unavailable" | "effort_unavailable">;
  setModel(agentId: string, model: ModelSelection): void;
}) {
  const permitted = () => {
    const agent = config.registry.get(config.agentId);
    return !!agent && agent.canCreateAgents && !agent.globalListening;
  };
  const active = (task: RoutedTask) => {
    const saved = config.tasks.getTask(task.id);
    return (
      task.origin.platform !== "delegated" &&
      task.agentId === config.agentId &&
      task.scheduleId === undefined &&
      task.contactId === undefined &&
      saved?.status === "running" &&
      saved.agentId === task.agentId &&
      JSON.stringify(saved.origin) === JSON.stringify(task.origin) &&
      permitted() &&
      config.canReach(saved)
    );
  };
  const created = (agent: { id: string; name: string }) => ({
    status: "created",
    agentId: agent.id,
    name: agent.name,
    panelPath: `/agents/${agent.id}`,
    notice: AGENT_CREATE_NOTICE,
  });
  const rejected = (reason: string) => ({ status: "rejected", reason });
  const atLimit = () =>
    config.registry.countCreatedBy(config.agentId) >= MAX_CREATED_AGENTS;
  return {
    operations(task: RoutedTask): string[] {
      return active(task) ? [AGENT_CREATE_OPERATION] : [];
    },
    handlers(guard: ApprovalGate["guard"]): ServerToolHandler[] {
      return [
        {
          operation: AGENT_CREATE_OPERATION,
          write: true,
          validate(value) {
            const parsed = input.safeParse(value);
            return parsed.success ? parsed.data : undefined;
          },
          authorize: (task) => active(task),
          async execute(task, args, context) {
            const { name, instructions, model } = args as z.infer<typeof input>;
            const previous = config.registry.findCreatedByInvocation(
              task.id,
              context.invocationId,
            );
            if (previous) return created(previous);
            if (atLimit())
              return rejected(
                `This agent already created ${MAX_CREATED_AGENTS} agents. Ask the owner to delete some from the panel first.`,
              );
            if (model) {
              const check = await config.checkModel(model);
              if (check !== "ok")
                return rejected(
                  check === "effort_unavailable"
                    ? "That reasoning effort is not available for the selected model."
                    : "That model is not available. Omit the model to use the default.",
                );
            }
            const outcome = await guard(
              task,
              {
                actionType: AGENT_CREATE_OPERATION,
                target: AGENT_CREATE_TARGET,
                ttlMs: 30_000,
                summary: `Create a new agent named “${redactSummary(name).slice(0, 128)}”${
                  instructions.trim()
                    ? `: ${redactSummary(instructions).slice(0, 120)}`
                    : ""
                }`,
                arguments: args,
              },
              async (signal) => {
                signal.throwIfAborted();
                if (!active(task))
                  throw new Error("Agent creation is not authorized");
                const again = config.registry.findCreatedByInvocation(
                  task.id,
                  context.invocationId,
                );
                if (again) return created(again);
                if (atLimit()) throw new Error("Created agent limit reached");
                const creator = config.registry.get(config.agentId)!;
                const agent = config.create({
                  name,
                  instructions,
                  ownerId: creator.ownerId ?? undefined,
                  ownerUserId: creator.ownerUserId,
                  createdBy: {
                    agentId: config.agentId,
                    taskId: task.id,
                    invocationId: context.invocationId,
                  },
                });
                if (model) config.setModel(agent.agentId, model);
                return created({ id: agent.agentId, name: agent.name });
              },
              context.signal,
            );
            if (outcome.status !== "executed")
              throw new ToolExecutionError(
                outcome.status === "denied" ? "denied" : "failed",
              );
            return outcome.result;
          },
        },
      ];
    },
  };
}
