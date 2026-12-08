import { randomUUID } from "node:crypto";
import type { Engine } from "./engine.js";
import type { TaskStore } from "./task-store.js";
import { log as defaultLog, type Logger } from "./logger.js";
import {
  isContactKey,
  isTaskIdentity,
  isTaskToolAccess,
  type TaskIdentity,
  type TaskToolAccess,
} from "./task-identity.js";
import { createToolRequests, type ToolOutcome } from "./tool-requests.js";
import { modelSelection, type ModelSelection } from "./engine-usage.js";

const MAX_PROGRESS_EVENTS = 100;
/** Turns one Host runs at once: the owner's conversation plus global listening contacts. */
export const MAX_CONCURRENT_TURNS = 4;

export function createTaskRunner(
  store: TaskStore,
  engine: Engine,
  timeoutMs = 120_000,
  /** An unanswered approval request is denied after this long. */
  approvalTimeoutMs = 300_000,
  log: Logger = defaultLog,
  discardAttachment?: (hostTaskId: string) => void,
) {
  const approvals = new Map<
    string,
    { taskId: string; settle: (allow: boolean, reason: string) => void }
  >();
  let closing = false;
  /**
   * One turn per conversation lane: the owner's lane ("") and each contact's
   * own lane. Turns in different lanes run in parallel up to the cap.
   */
  const lanes = new Set<string>();
  const pending = new Set<Promise<unknown>>();
  const turns = new Map<
    string,
    {
      cancel: () => void;
      requests?: ReturnType<typeof createToolRequests>;
    }
  >();
  function track(work: Promise<unknown>) {
    pending.add(work);
    void work.finally(() => pending.delete(work)).catch(() => {});
  }
  function reserve(contactKey?: string) {
    const lane = contactKey ?? "";
    if (closing || lanes.has(lane) || lanes.size >= MAX_CONCURRENT_TURNS)
      return undefined;
    lanes.add(lane);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        lanes.delete(lane);
      }
    };
  }
  return {
    reserve,
    async submit(
      prompt: string,
      identity?: TaskIdentity,
      tools?: TaskToolAccess,
      sessionMode?: "fresh",
      model?: ModelSelection,
      attachmentMode?: "multiple",
      executionMode: "plan" | "build" = "build",
      contactKey?: string,
    ): Promise<string | undefined> {
      if (identity !== undefined && !isTaskIdentity(identity))
        throw new Error("Invalid task identity");
      if (tools !== undefined && (!identity || !isTaskToolAccess(tools)))
        throw new Error("Invalid task tool access");
      if (sessionMode !== undefined && (sessionMode !== "fresh" || !identity))
        throw new Error("Invalid session mode");
      if (
        contactKey !== undefined &&
        (!isContactKey(contactKey) || !identity || sessionMode !== undefined)
      )
        throw new Error("Invalid contact key");
      if (
        attachmentMode !== undefined &&
        (attachmentMode !== "multiple" || !identity || !tools)
      )
        throw new Error("Invalid attachment mode");
      if (executionMode !== "plan" && executionMode !== "build")
        throw new Error("Invalid execution mode");
      if (model && !identity) throw new Error("Invalid task model");
      model = model === undefined ? undefined : modelSelection.parse(model);
      // Copy before the first await: caller mutation cannot change the running turn.
      const executionIdentity =
        identity === undefined ? undefined : { ...identity };
      const toolAccess =
        tools === undefined ? undefined : structuredClone(tools);
      const release = reserve(contactKey);
      if (!release) return undefined;
      const id = randomUUID();
      try {
        const inserting = store.insert(
          id,
          prompt,
          executionIdentity,
          sessionMode,
          model,
          executionMode,
          contactKey,
        );
        track(inserting);
        await inserting;
      } catch (error) {
        release();
        throw error;
      }
      log.info("task.accepted", { taskId: id });
      let cancelRequested = false;
      let approvalCount = 0;
      let progressWrites: Promise<unknown> = Promise.resolve();
      const requests = toolAccess
        ? createToolRequests({
            store,
            hostTaskId: id,
            access: toolAccess,
            isActive: () => turns.has(id) && !cancelRequested && !closing,
          })
        : undefined;
      const denyPending = (reason: string) => {
        for (const entry of [...approvals.values()])
          if (entry.taskId === id) entry.settle(false, reason);
      };
      const requestApproval = (title: string) =>
        new Promise<boolean>((resolve) => {
          // Bounded, and never granted once the task is ending.
          if (cancelRequested || closing || approvalCount >= 20) {
            resolve(false);
            return;
          }
          approvalCount++;
          const approvalId = randomUUID();
          let settled = false;
          const timer = setTimeout(
            () => settle(false, "timed out"),
            approvalTimeoutMs,
          );
          const settle = (allow: boolean, reason: string) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            approvals.delete(approvalId);
            progressWrites = progressWrites
              .then(() =>
                store.progress(
                  id,
                  `Approval ${allow ? "granted" : `denied (${reason})`}: ${title}`.slice(
                    0,
                    300,
                  ),
                ),
              )
              .catch(() => {});
            resolve(allow);
          };
          approvals.set(approvalId, { taskId: id, settle });
          progressWrites = progressWrites
            .then(() =>
              store.approval(
                id,
                JSON.stringify({ id: approvalId, title: title.slice(0, 300) }),
              ),
            )
            .catch(() => settle(false, "could not be requested"));
        });
      const cancelled = new Promise<never>((_, reject) => {
        turns.set(id, {
          cancel: () => {
            cancelRequested = true;
            denyPending("task cancelled");
            void requests?.close();
            reject(new Error("Task cancelled"));
          },
          ...(requests ? { requests } : {}),
        });
      });
      cancelled.catch(() => {});
      const running = (async () => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let output = "";
        let progressCount = 0;
        const recordUnavailableUsage = async () => {
          if (model)
            await store
              .recordUsage(id, {
                model,
                tokens: null,
                costUsd: null,
                state: "unavailable",
              })
              .catch(() => log.warn("task.usage_unavailable", { taskId: id }));
        };
        try {
          await store.update(id, { status: "running" });
          if (closing) throw new Error("Host is stopping");
          if (cancelRequested) throw new Error("Task cancelled");
          const reason = await Promise.race([
            engine.run(
              prompt,
              (chunk) => {
                output = (output + chunk).slice(0, 64_000);
              },
              (message) => {
                // Ordered, bounded, and never able to fail or stall the task itself.
                if (progressCount >= MAX_PROGRESS_EVENTS) return;
                progressCount++;
                progressWrites = progressWrites
                  .then(() => store.progress(id, message.slice(0, 300)))
                  .catch(() => {});
              },
              requestApproval,
              {
                hostTaskId: id,
                executionMode,
                ...(sessionMode ? { sessionMode } : {}),
                ...(contactKey ? { contactKey } : {}),
                ...(model
                  ? {
                      model,
                      recordUsageBaseline: (reading) =>
                        store.recordUsageBaseline(id, reading),
                      recordUsage: (usage) => store.recordUsage(id, usage),
                    }
                  : {}),
                ...(attachmentMode ? { attachmentMode } : {}),
                ...(executionIdentity
                  ? { identity: { ...executionIdentity } }
                  : {}),
                ...(toolAccess
                  ? {
                      tools: structuredClone(toolAccess),
                      requestTool: requests!.request,
                    }
                  : {}),
              },
            ),
            cancelled,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new Error("Task timed out")),
                timeoutMs,
              );
            }),
          ]);
          denyPending("task ended");
          await requests?.close();
          await progressWrites;
          const status = closing ? "interrupted" : "completed";
          if (status !== "completed") discardAttachment?.(id);
          log.info("task.finished", { taskId: id, status, stopReason: reason });
          await recordUnavailableUsage();
          await store.update(id, { status, output, stopReason: reason });
        } catch {
          discardAttachment?.(id);
          denyPending("task ended");
          await requests?.close();
          await progressWrites;
          const status = closing
            ? "interrupted"
            : cancelRequested
              ? "cancelled"
              : "failed";
          log.warn("task.finished", { taskId: id, status });
          if (model) {
            await engine.stop(id).catch(() => {});
            await recordUnavailableUsage();
          }
          await store.update(id, { status, output });
        } finally {
          if (timer) clearTimeout(timer);
          turns.delete(id);
          try {
            await engine.stop(id);
          } finally {
            release();
          }
        }
      })();
      track(running);
      // Storage failures remain failures; never crash the host through an unhandled rejection.
      void running.catch(() =>
        log.error("task.finalize_failed", { taskId: id }),
      );
      return id;
    },
    /** Cancels only the named task, and only while it is the one running. */
    cancel(id: string): boolean {
      const turn = turns.get(id);
      if (!turn) return false;
      turn.cancel();
      return true;
    },
    /** Answers one pending approval; the approval must belong to that task. */
    decide(taskId: string, approvalId: string, allow: boolean): boolean {
      const entry = approvals.get(approvalId);
      if (!entry || entry.taskId !== taskId) return false;
      entry.settle(allow, "by the owner");
      return true;
    },
    async replyTool(
      taskId: string,
      invocationId: string,
      outcome: ToolOutcome,
    ): Promise<boolean> {
      return (
        (await turns.get(taskId)?.requests?.reply(invocationId, outcome)) ??
        false
      );
    },
    async isToolPending(
      taskId: string,
      invocationId: string,
    ): Promise<boolean> {
      return (
        (await turns.get(taskId)?.requests?.isPending(invocationId)) ?? false
      );
    },
    getCurrent: store.getCurrent,
    get: store.get,
    getEvents: store.getEvents,
    getUsage: store.getUsage,
    isBusy: () => lanes.size > 0,
    async close() {
      closing = true;
      for (const entry of [...approvals.values()])
        entry.settle(false, "host stopping");
      await Promise.all(
        [...turns.values()].map((turn) => turn.requests?.close()),
      );
      await engine.stop();
      while (pending.size) await Promise.allSettled([...pending]);
    },
  };
}
export type TaskRunner = ReturnType<typeof createTaskRunner>;
