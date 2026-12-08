import type { ServerToolHandler } from "../tasks/tool-dispatch.js";
import type { RoutedTask } from "../tasks/task-queue.js";
import type { ContactStore } from "./contact-store.js";

/** The one application operation a global listening contact task holds. */
export const REQUEST_HUMAN_OPERATION = "contact.request_human";

/**
 * Pauses the agent for the contact and tells the owner. It reads no data, so
 * a customer cannot use it to reach anything beyond their own conversation.
 */
export function createHandoffTool(deps: {
  contacts: Pick<ContactStore, "get" | "requestHuman">;
  notifyOwner(
    agentId: string,
    contact: { id: string; name: string; handoffAt: number },
    reason: string,
  ): Promise<unknown>;
}): ServerToolHandler {
  const contactOf = (task: RoutedTask) =>
    task.contactId === undefined
      ? undefined
      : deps.contacts.get(task.agentId, task.contactId);
  return {
    operation: REQUEST_HUMAN_OPERATION,
    write: true,
    validate(value) {
      if (!value || typeof value !== "object" || Array.isArray(value))
        return undefined;
      const { reason } = value as Record<string, unknown>;
      if (
        Object.keys(value).some((key) => key !== "reason") ||
        (reason !== undefined &&
          (typeof reason !== "string" || reason.length > 500))
      )
        return undefined;
      return { reason: typeof reason === "string" ? reason.trim() : "" };
    },
    authorize: (task) => !!contactOf(task),
    async execute(task, args) {
      const contact = contactOf(task);
      if (!contact) throw new Error("Contact unavailable");
      const reason = String(args.reason);
      if (deps.contacts.requestHuman(task.agentId, contact.id, reason)) {
        const paused = deps.contacts.get(task.agentId, contact.id);
        await deps
          .notifyOwner(
            task.agentId,
            {
              id: contact.id,
              name: contact.displayName || contact.platformUserId,
              handoffAt: paused?.handoffAt ?? Date.now(),
            },
            reason,
          )
          .catch(() => {});
      }
      return {
        status: "requested",
        instruction:
          "A person was notified and will reply in this chat. Tell the user briefly, then stop.",
      };
    },
  };
}
