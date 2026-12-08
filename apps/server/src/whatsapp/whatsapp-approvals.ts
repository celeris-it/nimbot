import { randomBytes } from "node:crypto";
import type { WhatsAppQueuedTask } from "../tasks/task-queue.js";
import type { HostApproval } from "../host/host-tasks.js";
import type { WhatsAppButton } from "./whatsapp-notifications.js";

/** A reply-button press read from a verified webhook delivery. */
export interface WhatsAppButtonReply {
  phoneNumberId: string;
  ownerId: string;
  /** The interactive message the owner answered (the reply context). */
  messageId: string;
  buttonId: string;
}

export const approvalButtons = (key: string): WhatsAppButton[] => [
  { id: `ap:${key}:y`, title: "Approve", allow: true },
  { id: `ap:${key}:n`, title: "Deny", allow: false },
];

/** In-memory, single-use approvals. Restart invalidates all keys; the Host times out to deny. */
export function createWhatsAppApprovals(
  deps: {
    isActive(task: WhatsAppQueuedTask): boolean;
    send(
      task: WhatsAppQueuedTask,
      text: string,
      buttons: WhatsAppButton[],
    ): Promise<string>;
    decide(
      task: WhatsAppQueuedTask,
      approval: HostApproval,
      allow: boolean,
    ): Promise<boolean>;
  },
  now = Date.now,
  ttlMs = 600000,
) {
  const pending = new Map<
    string,
    {
      task: WhatsAppQueuedTask;
      approval: HostApproval;
      expires: number;
      messageId?: string;
    }
  >();
  return {
    async ask(task: WhatsAppQueuedTask, approval: HostApproval) {
      for (const [key, entry] of pending)
        if (entry.expires <= now()) pending.delete(key);
      const key = randomBytes(9).toString("base64url");
      const entry = {
        task: { ...task, origin: { ...task.origin } },
        approval: { ...approval },
        expires: now() + ttlMs,
        messageId: undefined as string | undefined,
      };
      try {
        if (!deps.isActive(task)) throw new Error("Inactive task");
        pending.set(key, entry);
        entry.messageId = await deps.send(
          task,
          `Approval needed: ${approval.title.slice(0, 300)}\nThe agent waits for your answer; no answer counts as deny.`,
          approvalButtons(key),
        );
        if (!deps.isActive(task)) throw new Error("Inactive task");
      } catch {
        // An undeliverable request (including a closed 24-hour window) is a denial.
        pending.delete(key);
        await deps.decide(task, approval, false);
      }
    },
    async answer(
      agentId: string,
      reply: WhatsAppButtonReply,
    ): Promise<"ok" | "expired"> {
      const match = /^ap:([A-Za-z0-9_-]{12}):(y|n)$/.exec(reply.buttonId);
      if (!match) return "expired";
      const entry = pending.get(match[1]!);
      if (!entry) return "expired";
      const { task, approval } = entry;
      if (
        task.agentId !== agentId ||
        task.origin.phoneNumberId !== reply.phoneNumberId ||
        task.origin.ownerId !== reply.ownerId ||
        entry.messageId === undefined ||
        entry.messageId !== reply.messageId
      )
        return "expired";
      pending.delete(match[1]!);
      if (entry.expires <= now() || !deps.isActive(task)) return "expired";
      return (await deps.decide(task, approval, match[2] === "y"))
        ? "ok"
        : "expired";
    },
    close() {
      pending.clear();
    },
  };
}
