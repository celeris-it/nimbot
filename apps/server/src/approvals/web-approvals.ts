import { randomBytes } from "node:crypto";

export interface WebApproval {
  id: string;
  taskId: string;
  text: string;
  expiresAt: number;
}

/** Browser approvals share the installation administrator identity. Tickets stay on the Server. */
export function createWebApprovals(
  isActive: (taskId: string, allowCompleted: boolean) => boolean,
) {
  const pending = new Map<
    string,
    WebApproval & {
      answer(allow: boolean): Promise<boolean>;
      signal?: AbortSignal;
      allowCompleted: boolean;
    }
  >();
  function prune() {
    for (const [id, entry] of pending) {
      if (
        entry.expiresAt <= Date.now() ||
        entry.signal?.aborted ||
        !isActive(entry.taskId, entry.allowCompleted)
      )
        pending.delete(id);
    }
  }
  return {
    add(
      taskId: string,
      text: string,
      answer: (allow: boolean) => Promise<boolean>,
      expiresAt = Date.now() + 600_000,
      signal?: AbortSignal,
      allowCompleted = false,
    ) {
      prune();
      if (
        pending.size >= 100 ||
        !isActive(taskId, allowCompleted) ||
        signal?.aborted
      )
        throw new Error("Approval unavailable");
      const id = randomBytes(9).toString("base64url");
      pending.set(id, {
        id,
        taskId,
        text,
        expiresAt,
        answer,
        signal,
        allowCompleted,
      });
      return id;
    },
    list(): WebApproval[] {
      prune();
      return [...pending.values()].map(({ id, taskId, text, expiresAt }) => ({
        id,
        taskId,
        text,
        expiresAt,
      }));
    },
    async answer(id: string, allow: boolean) {
      prune();
      const entry = pending.get(id);
      if (!entry) return false;
      pending.delete(id);
      return entry.answer(allow);
    },
    close() {
      pending.clear();
    },
  };
}
