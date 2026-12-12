import { createWebChatFiles } from "./web-chat-files.js";
import type { WebApproval } from "../approvals/web-approvals.js";
import type { createAgentTaskServices } from "../tasks/agent-task-services.js";
import {
  createExecutionHistory,
  type ExecutionDetail,
} from "../tasks/execution-history.js";
import type { TaskStore } from "../tasks/task-queue.js";

export interface ChatExchange extends ExecutionDetail {
  attachment: boolean;
  filesPending: boolean;
  files: ReturnType<ReturnType<typeof createWebChatFiles>["list"]>;
  notices: { id: string; text: string; createdAt: number }[];
}
export interface ChatPage {
  exchanges: ChatExchange[];
  nextCursor: string | null;
  approvals: WebApproval[];
  available: boolean;
}
export interface ChatUpdates {
  since: number;
  replies: { id: string; agentId: string; finishedAt: number }[];
}
export function createWebChat(
  store: TaskStore,
  stateDir: string,
  services: Pick<
    ReturnType<typeof createAgentTaskServices>,
    "get" | "webApprovalList" | "answerWebApproval"
  >,
  available: (agentId: string) => boolean,
) {
  const files = createWebChatFiles(store, stateDir);
  const history = createExecutionHistory(store, stateDir);
  return {
    available,
    files,
    updates(since?: number): ChatUpdates {
      // The first visit establishes a server-clock baseline, not an unread backlog.
      if (since === undefined) return { since: Date.now(), replies: [] };
      return {
        since,
        replies: store
          .chatReplyCandidates(since)
          .flatMap(({ saved, ...reply }) =>
            saved || history.detail(reply.agentId, reply.id)?.response
              ? [reply]
              : [],
          ),
      };
    },
    list(agentId: string, before?: number): ChatPage {
      const pendingExports = new Set(store.pendingWebExports(agentId));
      if (available(agentId) && pendingExports.size)
        void services
          .get(agentId)
          .then((service) => service.recoverWebFiles())
          .catch(() => {});
      const page = store.listChatTasks(agentId, before);
      return {
        exchanges: page.ids.flatMap((id) => {
          const detail = history.detail(agentId, id);
          if (!detail) return [];
          const task = store.getTask(id);
          return [
            {
              ...detail,
              files: files.list(agentId, id),
              filesPending: pendingExports.has(id),
              attachment:
                !!task &&
                (("telegramDocument" in task && !!task.telegramDocument) ||
                  ("discordAttachment" in task && !!task.discordAttachment) ||
                  ("whatsappAttachment" in task && !!task.whatsappAttachment)),
              notices: store.chatNotices(id),
            },
          ];
        }),
        nextCursor: page.nextCursor,
        approvals: services.webApprovalList(agentId),
        available: available(agentId),
      };
    },
    async submit(
      agentId: string,
      text: string,
      requestId: string,
      fileIds: readonly string[] = [],
    ) {
      return (await services.get(agentId)).submitWeb(text, requestId, fileIds);
    },
    answer: services.answerWebApproval,
  };
}
