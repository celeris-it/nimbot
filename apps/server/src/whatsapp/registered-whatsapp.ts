import type { createBotTasks } from "../tasks/bot-tasks.js";
import type { WhatsAppQueuedTask } from "../tasks/task-queue.js";
import type { openWhatsAppInbox } from "./whatsapp-inbox.js";
import type { WhatsAppButtonReply } from "./whatsapp-approvals.js";
import { log } from "../logger.js";

type Runner = Pick<
  ReturnType<typeof createBotTasks>,
  "submitWhatsApp" | "whatsappControl" | "answerWhatsApp" | "resume"
>;

/**
 * Moves saved owner messages into each agent's task queue. Webhook delivery
 * persists first; this only admits what is already durable, in order.
 */
export function createRegisteredWhatsApp(deps: {
  inbox: Pick<ReturnType<typeof openWhatsAppInbox>, "pending" | "markHandled">;
  get(id: string): Promise<Runner>;
  listSchedules?(
    agentId: string,
    origin: WhatsAppQueuedTask["origin"],
  ): Promise<void>;
  /** A short notice in a contact's chat; it never creates a task. */
  replyToContact?(
    agentId: string,
    contactId: string,
    origin: WhatsAppQueuedTask["origin"],
    text: string,
  ): Promise<unknown>;
}) {
  const active = new Set<string>();
  const chains = new Map<string, Promise<void>>();
  let closed = false;
  const pending = new Set<Promise<unknown>>();
  function track<T>(work: Promise<T>): Promise<T> {
    pending.add(work);
    void work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  }
  async function dispatch(id: string) {
    if (closed || !active.has(id)) return;
    const runner = await deps.get(id);
    if (closed || !active.has(id)) return;
    for (const saved of deps.inbox.pending(id)) {
      if (closed || !active.has(id)) return;
      const origin = {
        platform: "whatsapp" as const,
        phoneNumberId: saved.phoneNumberId,
        ownerId: saved.ownerId,
        messageId: saved.messageId,
      };
      const command = saved.attachment ? undefined : saved.content.trim();
      if (saved.contactId !== undefined) {
        if (command === "/stop") runner.whatsappControl.stop(origin);
        else if (command?.startsWith("/"))
          void track(
            deps.replyToContact?.(
              id,
              saved.contactId,
              origin,
              "Command not available. Send a text message.",
            ) ?? Promise.resolve(),
          ).catch(() => {});
        else
          runner.submitWhatsApp(
            origin,
            saved.content,
            undefined,
            saved.contactId,
          );
        deps.inbox.markHandled(saved.id);
      } else if (command === "/stop") {
        deps.inbox.markHandled(saved.id);
        runner.whatsappControl.stop(origin);
      } else if (command === "/schedules") {
        deps.inbox.markHandled(saved.id);
        if (deps.listSchedules)
          void track(deps.listSchedules(id, origin)).catch(() => {});
      } else {
        // The task store deduplicates by message ID if marking fails after submission.
        if (saved.attachment)
          runner.submitWhatsApp(origin, saved.content, saved.attachment);
        else runner.submitWhatsApp(origin, saved.content);
        deps.inbox.markHandled(saved.id);
      }
    }
    runner.resume();
  }
  /** Serialize per agent so concurrent webhooks never reorder messages. */
  function schedule(id: string) {
    const previous = chains.get(id) ?? Promise.resolve();
    const next = previous
      .then(() => dispatch(id))
      .catch(() => {
        // Messages stay saved and are admitted on the next delivery or start.
        log.warn("whatsapp.dispatch_failed", { agentId: id });
      });
    chains.set(id, next);
    void next.finally(() => {
      if (chains.get(id) === next) chains.delete(id);
    });
    return track(next);
  }
  return {
    start(id: string) {
      if (closed) return Promise.resolve();
      active.add(id);
      return schedule(id);
    },
    stop(id: string) {
      active.delete(id);
    },
    /** Called after the webhook has persisted new messages. */
    received(id: string) {
      return schedule(id);
    },
    async answer(id: string, reply: WhatsAppButtonReply) {
      if (closed || !active.has(id)) return "expired" as const;
      return (await deps.get(id)).answerWhatsApp(reply);
    },
    getState(id: string) {
      return active.has(id) ? ("connected" as const) : ("stopped" as const);
    },
    async close() {
      closed = true;
      active.clear();
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
}
